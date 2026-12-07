// Ajudas automáticas do jogador humano (úteis no celular): pegar o loot ao alcance e beber poção no limiar escolhido.
// São opções do jogador (guardadas no aparelho); os heróis têm a própria IA e não passam por aqui.
import { chebyshev } from '../../domain/value-objects/position';
import { castCheck, castSpell } from '../abilities/spells';
import { lootUnitValue, takeAllNearbyLoot, useInventoryItem } from '../inventory/inventoryService';
import { actorById, partyOf } from '../social/social';
import type { World } from '../simulation/World';
import { POTION, isReady } from '../../domain/rules/cooldowns';
import { canDrink, potionKind } from '../../domain/rules/potions';

export interface AutoSettings {
  /** Pegar o loot ao alcance sozinho. */
  autoLoot: boolean;
  /** Gestão do loot automático: o que pegar (ouro, equipamento, poções, materiais) e o valor mínimo por unidade. */
  lootGold: boolean;
  lootGear: boolean;
  lootPotions: boolean;
  lootMaterials: boolean;
  /** Itens que valem menos que isto por unidade (o que a loja paga) ficam no chão; 0 = pega tudo. */
  lootMinValue: number;
  /** Cura automática (caixa principal): liga as opções abaixo. */
  autoHeal: boolean;
  /** Usar poção de cura abaixo desta fração da vida máxima. */
  potionHp: boolean;
  hpBelow: number;
  /** Usar poção de mana abaixo desta fração da mana máxima. */
  potionMana: boolean;
  manaBelow: number;
  /** Usar magia de cura (Respiro Vital) abaixo desta fração da vida. */
  spellHeal: boolean;
  healBelow: number;
  /** Druida: Cura Intensa no grupo quando você ou um aliado a até 12 tiles cai abaixo desta fração. */
  healGroup: boolean;
  groupBelow: number;
  /** Qual poção usar primeiro: a que mais se ajusta ao que falta, a menor ou a maior. */
  prefer: 'fit' | 'small' | 'large';
  /** Auto-ataque no grupo: seguindo outro líder, a IA ataca pela dinâmica de caça e pelo modo de ataque do grupo. */
  partyAutoAttack: boolean;
}

export const DEFAULT_AUTO: AutoSettings = {
  autoLoot: false,
  lootGold: true,
  lootGear: true,
  lootPotions: true,
  lootMaterials: true,
  lootMinValue: 0,
  autoHeal: false,
  potionHp: true,
  hpBelow: 0.4,
  potionMana: true,
  manaBelow: 0.25,
  spellHeal: false,
  healBelow: 0.6,
  healGroup: false,
  groupBelow: 0.5,
  prefer: 'fit',
  partyAutoAttack: false,
};

/** Aceita o formato antigo das configurações (autoPotion/autoHeal avulsos) e completa o que falta com os padrões. */
export function migrateAuto(saved: Record<string, unknown>): Partial<AutoSettings> {
  if ('potionHp' in saved || !('autoPotion' in saved)) return saved as Partial<AutoSettings>;
  const oldPotion = saved.autoPotion === true;
  const oldSpell = saved.autoHeal === true;
  return {
    ...(saved as Partial<AutoSettings>),
    autoHeal: oldPotion || oldSpell,
    potionHp: oldPotion,
    potionMana: oldPotion && Number(saved.manaBelow ?? 0) > 0,
    spellHeal: oldSpell,
  };
}

/** O loot automático pega este item? (categoria marcada e valor por unidade acima do mínimo) */
export function autoLootWants(w: World, a: AutoSettings, itemId: string): boolean {
  const def = w.data.items[itemId];
  if (!def) return false;
  const ok = def.slot ? a.lootGear : def.type === 'potion' ? a.lootPotions : a.lootMaterials;
  return ok && (a.lootMinValue <= 0 || lootUnitValue(w, itemId) >= a.lootMinValue);
}

/** Índice da poção da mochila (de vida ou de mana) conforme a preferência; -1 se não houver. */
export function choosePotion(
  w: World,
  kind: 'heal' | 'mana',
  missing: number,
  prefer: AutoSettings['prefer'],
): number {
  const level = w.player.character.level;
  const owned = w.player.character.inventory
    .map((st, i) => {
      // poção acima do nível dele não conta (não dá para beber)
      const def = st ? w.data.items[st.itemId] : undefined;
      const use =
        st && st.count > 0 && potionKind(def) === kind && canDrink(def, level) ? def?.use : undefined;
      return {
        i,
        v: kind === 'heal' ? (use?.heal ?? 0) : (use?.mana ?? 0),
        other: kind === 'heal' ? (use?.mana ?? 0) : (use?.heal ?? 0),
      };
    })
    .filter((p) => p.v > 0 && !p.other)
    .sort((a, b) => a.v - b.v);
  if (!owned.length) return -1;
  if (prefer === 'small') return owned[0]!.i;
  if (prefer === 'large') return owned[owned.length - 1]!.i;
  return (owned.find((p) => p.v >= missing * 0.8) ?? owned[owned.length - 1])!.i;
}

// Polling belongs to the world, never to the module or a previous session.
const nextAutoAt = new WeakMap<World, number>();

/** Vida (fração) do membro do grupo mais ferido ao alcance da Bênção da Seiva (inclui você). */
function weakestAround(w: World, radius: number): number {
  const p = w.player;
  let lowest = p.character.health / Math.max(1, p.stats.maxHealth);
  for (const id of partyOf(w, p.id)?.members ?? []) {
    const m = id === p.id ? null : actorById(w, id);
    if (!m || m.dead || chebyshev(m, p) > radius) continue;
    lowest = Math.min(lowest, m.character.health / Math.max(1, m.stats.maxHealth));
  }
  return lowest;
}

/** Cura sozinho com magia: Cura Intensa no grupo (Druida) e/ou Respiro Vital em si mesmo. */
function autoHealSpell(w: World, a: AutoSettings): boolean {
  const p = w.player;
  const sap = w.data.spells.sap_blessing;
  if (
    a.healGroup &&
    p.character.vocation === 'druid' &&
    sap &&
    weakestAround(w, sap.partyRadius ?? 12) < a.groupBelow &&
    castCheck(w, sap).ok
  )
    return castSpell(w, sap.id);
  const light = w.data.spells.light_heal;
  const mine = p.character.health / Math.max(1, p.stats.maxHealth);
  if (a.spellHeal && mine < a.healBelow && light && castCheck(w, light).ok) return castSpell(w, light.id);
  return false;
}

/** Chamado a cada passo com o jogador humano como ator. */
export function updateAutoPlay(w: World): void {
  const a = w.auto;
  const p = w.player;
  if ((!a.autoLoot && !a.autoHeal) || p.dead || w.now < (nextAutoAt.get(w) ?? 0)) return;
  nextAutoAt.set(w, w.now + 400);
  if (a.autoHeal) {
    // Healing spells and potions have independent exhaustion groups.
    autoHealSpell(w, a);
    const pct = p.character.health / Math.max(1, p.stats.maxHealth);
    const manaPct = p.character.mana / Math.max(1, p.stats.maxMana);
    if (isReady(p.cooldowns, POTION, w.now)) {
      let drank = false;
      // Critical health has priority, but a missing/unusable HP potion must not block mana.
      if (a.potionHp && pct < a.hpBelow) {
        const idx = choosePotion(w, 'heal', p.stats.maxHealth - p.character.health, a.prefer);
        if (idx >= 0) drank = useInventoryItem(w, idx);
      }
      if (!drank && a.potionMana && a.manaBelow > 0 && manaPct < a.manaBelow) {
        const idx = choosePotion(w, 'mana', p.stats.maxMana - p.character.mana, a.prefer);
        if (idx >= 0) useInventoryItem(w, idx);
      }
    }
  }
  // pega o loot ao alcance conforme a gestão do loot (nunca o que você mesmo jogou no chão: esse só pela janela de loot)
  if (a.autoLoot)
    takeAllNearbyLoot(w, (bag) => !bag.dropped, { gold: a.lootGold, item: (st) => autoLootWants(w, a, st.itemId) });
}
