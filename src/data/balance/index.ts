// Parâmetros de balanceamento documentados em docs/BALANCE.md.
import type { BalanceConfig } from '../../domain/entities/definitions';

export const BALANCE: BalanceConfig = {
  // XP total para o nível L = 45 * (L - 1)^2.15  -> nv2: 45, nv3: 199, nv4: 486, nv5: 885
  experience: { base: 45, exponent: 2.15 },
  // Tentativas para subir do nível n: 22 * 1.12^(n - 10) * multiplicador da vocação
  skills: { startLevel: 10, baseTries: 22, growth: 1.12 },
  // Mana gasta para subir do Magic Level n: 1000 * crescimento^n * multiplicador (os dois por vocação, em vocations.ts)
  magic: { baseMana: 1000, growth: 1.05 },
  combat: {
    globalSpellCooldownMs: 1000,
    // exaustão entre magias de ataque e entre magias de cura (grupos separados: dá para atacar e curar juntos)
    attackExhaustMs: 2000,
    healExhaustMs: 2000,
    potionCooldownMs: 1000,
    unarmedAttack: 7,
    blockChanceBase: 0.05,
    blockChancePerSkill: 0.008,
    maxBlockChance: 0.45,
    pvpDamageMultiplier: 0.5,
    shieldingTriesPerHit: 1,
    // arco/lança com o alvo encostado: erra mais e bate mais fraco (o ideal é manter 2+ tiles)
    pointBlankHitMultiplier: 0.75,
    pointBlankDamageMultiplier: 0.75,
    shieldingWindowMs: 2000,
    shieldingMaxAttackers: 2,
    shieldingAttackWindowMs: 5000,
  },
  player: { inventorySlots: 35, depotSlots: 50, regenTickMs: 2000, deathXpPenalty: 1, deathSkillPenalty: 1, respawnInvulnerableMs: 3000 },
  world: { lootDecayMs: 180000, corpseDecayMs: 15000, aiSleepDistance: 40 },
  // 6 faixas x 3 espécies; cada faixa com o dobro de vida e ataque da anterior (32x da primeira à última)
  // xpRate: experiência das criaturas a 1/4 da base (temporada 2 deixou pela metade; nov/2026 cortou mais 50%)
  // hpRate: vida de todas as criaturas em dobro (nov/2026)
  creatures: { baseHealth: 40, baseAttack: 5, baseExperience: 12, baseGold: 4.5, tierRatio: 2, xpRatio: 3, goldRatio: 2.2, leashMultiplier: 2, speedScale: 0.7, xpRate: 0.25, hpRate: 2 },
};
