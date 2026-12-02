// Ferramenta: isola a queda de XP do Paladin cruzando o custo da Chuva de Flechas (60/45 de base) com as recargas
// antigas/novas das 4 magias do Paladin. Mesmas sementes, mundo novo por rodada, herói padrão (Distanciado).
// Uso (PowerShell): $env:RPGZIM_TOOLS='1'; npx vitest run --testTimeout=3600000 tests/tools/paladin-diag.test.ts
import { test } from 'vitest';
import { writeFileSync } from 'node:fs';
import { GAME_DATA } from '../../src/data';
import { createCharacter } from '../../src/domain/rules/character';
import { totalXpForLevel } from '../../src/domain/rules/experience';
import { spellManaCost } from '../../src/domain/rules/spells';
import { makeSim, advance } from '../helpers';
import type { HeroEntity } from '../../src/game/entities/types';

const SEEDS = (process.env.DIAG_SEEDS ?? '11,23,37').split(',').map(Number);
const MINUTES = Number(process.env.DIAG_MINUTES ?? 12);
const OLD_CD: Record<string, number> = { arrow_rain: 4000, stunning_arrow: 6000, divine_shot: 6000, sacred_fire: 6000 };
const NEW_CD: Record<string, number> = { arrow_rain: 2000, stunning_arrow: 4000, divine_shot: 4000, sacred_fire: 4000 };
const VARIANTS = [
  { id: 'A antigo (60 / cd antigo)', mana: 60, cd: OLD_CD },
  { id: 'B só mana (45 / cd antigo)', mana: 45, cd: OLD_CD },
  { id: 'C só recarga (60 / cd novo)', mana: 60, cd: NEW_CD },
  { id: 'D atual (45 / cd novo)', mana: 45, cd: NEW_CD },
];

function run(seed: number) {
  const sim = makeSim('knight', { seed });
  const w = sim.world;
  const def = GAME_DATA.heroes.distanciado!;
  const c = createCharacter(GAME_DATA, { id: def.slotId, name: def.name, vocation: def.vocation, now: 0, position: w.map.playerStart });
  c.level = 4;
  c.experience = totalXpForLevel(4, GAME_DATA.balance.experience);
  c.gold = 500;
  const h = sim.addHero(def, c) as HeroEntity;
  const xp0 = h.character.experience;
  let xp = 0, kills = 0, deaths = 0, hp = 0, mp = 0, manaOnSpells = 0;
  const casts: Record<string, number> = {};
  const modeS: Record<string, number> = {};
  h.scope.events.on('xpGained', (e) => { xp += e.amount; kills++; });
  h.scope.events.on('itemUsed', (e) => { if (e.itemId.startsWith('potion_health')) hp++; else if (e.itemId.startsWith('potion_mana')) mp++; });
  w.events.on('spellCast', (e) => {
    if (e.casterId !== h.id) return;
    casts[e.spellId] = (casts[e.spellId] ?? 0) + 1;
    const sp = GAME_DATA.spells[e.spellId];
    if (sp) manaOnSpells += spellManaCost(sp, h.character.level);
  });
  w.events.on('entityDied', (e) => { if (e.entityId === h.id) deaths++; });
  for (let s = 0; s < MINUTES * 60; s++) {
    advance(sim, 1000, 50);
    w.player.character.health = w.player.stats.maxHealth;
    modeS[h.brain.mode] = (modeS[h.brain.mode] ?? 0) + 1;
  }
  return { seed, xp, net: h.character.experience - xp0, kills, deaths, hp, mp, level: h.character.level, casts, manaOnSpells, modeS };
}

test('diagnóstico do Paladin', () => {
  const spells = GAME_DATA.spells as Record<string, { manaCost: number; cooldownMs: number }>;
  const saved = Object.fromEntries(Object.keys(OLD_CD).map((id) => [id, { ...spells[id]! }]));
  const out: unknown[] = [];
  try {
    for (const v of VARIANTS) {
      spells.arrow_rain!.manaCost = v.mana;
      for (const [id, cd] of Object.entries(v.cd)) spells[id]!.cooldownMs = cd;
      for (const seed of SEEDS) {
        const r = run(seed);
        out.push({ variant: v.id, ...r });
        writeFileSync(process.env.DIAG_OUT ?? 'C:/Users/Public/paladin-diag.json', JSON.stringify(out, null, 1));
      }
    }
  } finally {
    for (const [id, s] of Object.entries(saved)) Object.assign(spells[id]!, s);
  }
});
