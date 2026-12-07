// Auto-ataque do jogador no grupo: com você seguindo outro líder (formação "seguir"), a IA escolhe os alvos pela
// dinâmica de caça do grupo (alvo do líder, líder + defesa, mais próximo, lurar) e usa as magias de ataque conforme o
// modo de ataque (econômico ou extremo). Você continua no controle: um alvo que você marcou é respeitado, e andar por
// conta própria funciona como sempre (o seguir volta sozinho).
import { chebyshev } from '../../domain/value-objects/position';
import { spellManaCost } from '../../domain/rules/spells';
import { castCheck, castSpell } from '../abilities/spells';
import { currentActorTarget, currentTarget, hasLineOfSight, setTarget } from '../combat/combat';
import type { MonsterEntity, PlayerEntity } from '../entities/types';
import { actorById, partyOf, type Party } from '../social/social';
import type { World } from '../simulation/World';
import { isPz } from '../world/GameMap';
import { spellAverage } from './heroTactics';

interface AutoState {
  nextAt: number;
  /** Alvo que a IA escolheu (um alvo marcado por você não é trocado). */
  picked: string | null;
}
const states = new WeakMap<World, AutoState>();

/** Até onde (casas do jogador) o auto-ataque procura criaturas. */
const SCAN = 8;
/** Distância máxima do líder para a criatura entrar na conta (o grupo não se separa). */
const LEADER_RANGE = 7;
const LURE_RANGE = 9;

/** O auto-ataque do grupo vale agora? (ligado, você no grupo, não é o líder e está seguindo) */
export function partyAutoAttackActive(w: World): boolean {
  const p = w.human;
  if (!w.auto.partyAutoAttack || p.dead) return false;
  const party = partyOf(w, p.id);
  return !!party && party.leaderId !== p.id && party.formation === 'follow';
}

function allowed(w: World, p: PlayerEntity, party: Party, leader: PlayerEntity, m: MonsterEntity): boolean {
  if (!m.alive || isPz(w.map, m.x, m.y) || chebyshev(m, p) > SCAN) return false;
  switch (party.targeting) {
    case 'leader':
      return leader.targetId === m.id;
    case 'leaderDefend':
      return leader.targetId === m.id || m.targetId === p.id;
    case 'lure':
      return !!m.targetId && party.members.includes(m.targetId) && chebyshev(m, leader) <= LURE_RANGE;
    default:
      return chebyshev(m, leader) <= LEADER_RANGE || m.targetId === p.id;
  }
}

function choose(w: World, p: PlayerEntity, party: Party, leader: PlayerEntity): MonsterEntity | null {
  const all = [...w.monsters.values()].filter((m) => allowed(w, p, party, leader, m) && hasLineOfSight(w, p, m));
  if (!all.length) return null;
  const leaderTarget = all.find((m) => m.id === leader.targetId);
  const onGroup = all.filter((m) => !!m.targetId && party.members.includes(m.targetId));
  const byDist = (a: MonsterEntity, c: MonsterEntity) => chebyshev(a, p) - chebyshev(c, p);
  switch (party.targeting) {
    case 'leader':
      return leaderTarget ?? null;
    case 'leaderDefend':
      return leaderTarget ?? all.filter((m) => m.targetId === p.id).sort(byDist)[0] ?? null;
    case 'lure':
      // o que o lurador trouxe: a de menos vida morre primeiro (o bolo diminui)
      return onGroup.sort((a, c) => a.hp - c.hp)[0] ?? null;
    default:
      return onGroup.sort(byDist)[0] ?? all.filter((m) => chebyshev(m, p) <= 5).sort(byDist)[0] ?? null;
  }
}

/** Criaturas na briga (batendo em alguém do grupo) a até `r` do ponto, e paradas que uma área acordaria. */
function around(w: World, party: Party, at: { x: number; y: number }, r: number): { fighting: number; idle: number } {
  let fighting = 0;
  let idle = 0;
  for (const m of w.monsters.values()) {
    if (!m.alive || Math.hypot(m.x - at.x, m.y - at.y) > r + 0.5) continue;
    if (m.targetId && party.members.includes(m.targetId)) fighting++;
    else if (!m.targetId && m.state !== 'returning') idle++;
  }
  return { fighting, idle };
}

/** Magias de ataque: econômico = a mais eficiente por mana, com mana sobrando; extremo = a que mais tira, sempre. */
function attackSpells(w: World, p: PlayerEntity, party: Party, t: MonsterEntity): void {
  const voc = p.character.vocation;
  const manaPct = p.character.mana / Math.max(1, p.stats.maxMana);
  const extreme = party.attackMode === 'extreme';
  // Paladino: Foco do Caçador ativo durante a luta
  const focus = w.data.spells.hunters_focus;
  if (focus?.vocations.includes(voc) && !p.buffs.some((b) => b.kind === 'basicDamage') && manaPct > 0.3 && castCheck(w, focus).ok) {
    castSpell(w, focus.id);
    return;
  }
  if (manaPct < (extreme ? 0.08 : 0.45)) return;
  let best: { id: string; score: number } | null = null;
  for (const id of w.data.vocations[voc].spells) {
    const s = w.data.spells[id];
    if (!s || s.effect !== 'damage' || !castCheck(w, s).ok) continue;
    let hits = 1;
    if (s.target === 'areaSelf' || s.target === 'areaTarget') {
      const c = around(w, party, s.target === 'areaSelf' ? p : t, s.radius ?? 1);
      // área: só com 2+ na briga e sem acordar criatura parada
      if (c.idle > 0 || c.fighting < 2) continue;
      hits = c.fighting;
    } else if (chebyshev(t, p) > Math.max(1, s.range)) continue;
    const dmg = spellAverage(w, p, id) * hits;
    const cost = Math.max(1, spellManaCost(s, p.character.level));
    const score = extreme ? dmg : dmg / cost;
    if (!best || score > best.score) best = { id, score };
  }
  if (best) castSpell(w, best.id);
}

/** Chamado a cada passo com o jogador humano como ator. */
export function updatePartyAutoAttack(w: World): void {
  if (w.player !== w.human || !partyAutoAttackActive(w)) return;
  const p = w.human;
  let st = states.get(w);
  if (!st) states.set(w, (st = { nextAt: 0, picked: null }));
  if (w.now < st.nextAt) return;
  st.nextAt = w.now + 300;
  if (isPz(w.map, p.x, p.y) || currentActorTarget(w)) return; // PvP é decisão sua
  const party = partyOf(w, p.id)!;
  const leader = actorById(w, party.leaderId);
  if (!leader || leader.dead) return;
  let t = currentTarget(w);
  // alvo escolhido pela IA que a dinâmica não permite mais (o líder trocou de alvo, a criatura se afastou): solta
  if (t && t.id === st.picked && !allowed(w, p, party, leader, t)) {
    setTarget(w, null);
    t = null;
  }
  if (!t) {
    const pick = choose(w, p, party, leader);
    st.picked = pick?.id ?? null;
    if (pick) setTarget(w, pick.id);
    t = currentTarget(w);
  }
  if (t && chebyshev(t, p) <= 7) attackSpells(w, p, party, t);
}
