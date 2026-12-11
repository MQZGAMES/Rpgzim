// Ferramenta: mana gasta em magias (o que treina Magic Level) e XP por hora de cada vocação num nível fixo.
// Os quatro heróis padrão soltos por ML_MINUTES no nível ML_LEVEL; o ML fica congelado (curva infinita) e o
// treino acumulado é somado a cada segundo, para medir só a mana gasta. Uso:
// RPGZIM_TOOLS=1 ML_LEVEL=50 ML_MINUTES=60 npx vitest run tests/tools/ml-rate.test.ts
// Com ML_SET="knight:12,paladin:21,sorcerer:72,druid:65" o ML fica nesses valores e não é congelado (compara XP/h e mortes).
import { test } from 'vitest';
import { GAME_DATA } from '../../src/data';
import { createCharacter } from '../../src/domain/rules/character';
import { refreshStats } from '../../src/game/progression/progression';
import { asActor } from '../../src/game/simulation/World';
import { makeSim, advance } from '../helpers';
import type { HeroEntity } from '../../src/game/entities/types';

const run = process.env.RPGZIM_TOOLS ? test : test.skip;

run('mana gasta por hora', { timeout: 3_600_000 }, () => {
  const minutes = Number(process.env.ML_MINUTES ?? 60);
  const level = Number(process.env.ML_LEVEL ?? 50);
  const seed = Number(process.env.ML_SEED ?? 11);
  const balance = GAME_DATA.balance as { magic: { baseMana: number } };
  const oldBase = balance.magic.baseMana;
  const set = process.env.ML_SET ? Object.fromEntries(process.env.ML_SET.split(',').map((p) => [p.split(':')[0], Number(p.split(':')[1])])) : null;
  if (!set) balance.magic.baseMana = 1e15;
  try {
    const sim = makeSim('druid', { seed });
    const w = sim.world;
    const mlFor = (v: string) => set?.[v] ?? Math.round(v === 'knight' ? level / 9 : v === 'paladin' ? level / 5 : level * 0.6);
    const heroes = Object.values(GAME_DATA.heroes).map((def) => {
      const c = createCharacter(GAME_DATA, { id: def.slotId, name: def.name, vocation: def.vocation, now: 0, position: w.map.playerStart });
      c.level = level;
      c.experience = Math.round(45 * Math.pow(level - 1, 2.15));
      c.bankGold = 2000 * level;
      for (const k of ['sword', 'club', 'axe', 'distance', 'shielding'] as const) if (c.skills[k]) c.skills[k].level = Math.round(10 + level * 0.9);
      c.skills.magic.level = mlFor(def.vocation);
      const h = sim.addHero(def, c) as HeroEntity;
      asActor(w, h, () => refreshStats(w));
      h.character.health = h.stats.maxHealth;
      h.character.mana = h.stats.maxMana;
      return h;
    });
    const mana = new Map<string, number>();
    const last = new Map<string, number>();
    const xp0 = new Map(heroes.map((h) => [h.id, h.character.experience]));
    for (let s = 0; s < minutes * 60; s++) {
      advance(sim, 1000, 50);
      w.human.character.health = w.human.stats.maxHealth;
      for (const h of heroes) {
        const t = h.character.skills.magic.tries;
        const d = t - (last.get(h.id) ?? 0);
        if (d > 0) mana.set(h.id, (mana.get(h.id) ?? 0) + d);
        last.set(h.id, t);
      }
    }
    const hours = minutes / 60;
    process.stderr.write(
      `\nML_RATE level=${level} seed=${seed} min=${minutes}\n` +
        heroes
          .map(
            (h) =>
              `ML_RATE ${h.character.vocation} lv${level} mana/h=${Math.round((mana.get(h.id) ?? 0) / hours)} xp/h=${Math.round((h.character.experience - xp0.get(h.id)!) / hours)} endLv=${h.character.level} deaths=${h.character.stats.deaths}`,
          )
          .join('\n') +
        '\n',
    );
  } finally {
    balance.magic.baseMana = oldBase;
  }
});
