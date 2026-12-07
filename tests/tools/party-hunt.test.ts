// Ferramenta: um grupo fixo de heróis (Knight, Sorcerer, Druid, Paladin) caçando junto por N minutos. Mede XP/h,
// mortes, poções gastas e o nível das caças escolhidas (o grupo de 4 deve ir para as áreas mais difíceis).
//   RPGZIM_TOOLS=1 PARTY_LEVEL=30 PARTY_MINUTES=60 PARTY_SEEDS=11,23 PARTY_SIZE=4 npx vitest run tests/tools/party-hunt.test.ts
import { test } from 'vitest';
import { GAME_DATA } from '../../src/data';
import { createCharacter } from '../../src/domain/rules/character';
import { refreshStats } from '../../src/game/progression/progression';
import { asActor } from '../../src/game/simulation/World';
import { acceptInvite, invite, partyOf } from '../../src/game/social/social';
import { advance, makeCharacter, worldMap } from '../helpers';
import { customHeroDef } from '../../src/data/heroes';
import { createRng } from '../../src/domain/value-objects/rng';
import { GameSimulation } from '../../src/game/simulation/GameSimulation';
import type { HeroEntity } from '../../src/game/entities/types';

test('grupo fixo caçando', { timeout: 3_600_000 }, () => {
  if (!process.env.RPGZIM_TOOLS) return;
  const minutes = Number(process.env.PARTY_MINUTES ?? 60);
  const level = Number(process.env.PARTY_LEVEL ?? 30);
  const size = Number(process.env.PARTY_SIZE ?? 4);
  const seeds = (process.env.PARTY_SEEDS ?? '11,23').split(',').map(Number);
  const vocs = ['knight', 'sorcerer', 'druid', 'paladin'] as const;
  const lines: string[] = [];
  let totalXp = 0;
  let totalDeaths = 0;
  let totalPots = 0;
  let totalHours = 0;
  for (const seed of seeds) {
    const sim = new GameSimulation({
      data: GAME_DATA,
      map: worldMap(),
      character: makeCharacter('druid'),
      rng: createRng(seed),
    });
    const w = sim.world;
    sim.teleportPlayer(20, 40);
    const heroes = vocs.slice(0, size).map((voc, i) => {
      const def = customHeroDef({ id: `pt_${i}`, name: `Pt${voc}`, vocation: voc });
      const c = createCharacter(GAME_DATA, { id: def.slotId, name: def.name, vocation: voc, now: 0, position: w.map.playerStart });
      c.level = level;
      c.bankGold = 20000 + level * 400;
      for (const k of ['sword', 'club', 'axe', 'distance', 'shielding'] as const)
        if (c.skills[k]) c.skills[k].level = Math.round(10 + level * 1.1);
      c.skills.magic.level = voc === 'sorcerer' || voc === 'druid' ? Math.round(level * 1.1) : Math.round(level / 4);
      const h = sim.addHero(def, c) as HeroEntity;
      asActor(w, h, () => refreshStats(w));
      h.character.health = h.stats.maxHealth;
      h.character.mana = h.stats.maxMana;
      h.brain.nextGroupAt = Infinity; // nada de grupos de ocasião: só o fixo
      return h;
    });
    const leader = heroes[0]!;
    for (const h of heroes.slice(1)) {
      invite(w, leader.id, h.id);
      acceptInvite(w, h.id, leader.id);
    }
    if (process.env.PARTY_DEBUG) process.stderr.write(`party: ${JSON.stringify(partyOf(w, leader.id)?.members)} ids ${heroes.map((h) => h.id)}
`);
    if (process.env.PARTY_TARGETING) partyOf(w, leader.id)!.targeting = process.env.PARTY_TARGETING as never;
    const potCount = (h: HeroEntity) =>
      h.character.inventory.reduce(
        (a, st) => a + (st && GAME_DATA.items[st.itemId]?.use?.heal && !GAME_DATA.items[st.itemId]?.use?.mana ? st.count : 0),
        0,
      );
    let deaths = 0;
    const ids = heroes.map((h) => h.id);
    sim.events.on('entityDied', (e) => {
      if (ids.includes(e.entityId)) {
        deaths++;
        const h = w.heroes.get(e.entityId);
        lines.push(`  s${seed} ☠ ${h?.character.name} por ${h?.brain.lastHitBy} presa=${h?.brain.quarry} modo=${h?.brain.mode}`);
      }
    });
    const xp0 = heroes.map((h) => h.character.experience);
    const quarries: Record<string, number> = {};
    let partyTicks = 0;
    let pots = 0;
    const lastPots = new Map(heroes.map((h) => [h.id, potCount(h)]));
    for (let s = 0; s < minutes * 60 * 4; s++) {
      advance(sim, 250, 50);
      w.human.character.health = w.human.stats.maxHealth;
      for (const h of heroes) {
        h.brain.groupUntil = w.now + 3600000;
        const p = potCount(h);
        const before = lastPots.get(h.id)!;
        if (p < before) pots += before - p;
        lastPots.set(h.id, p);
      }
      if (partyOf(w, leader.id)?.members.length === size) partyTicks++;
      else if (process.env.PARTY_DEBUG && s % 400 === 0) process.stderr.write(`t${s / 4}s party ${JSON.stringify(partyOf(w, leader.id)?.members)} modes ${heroes.map((h) => h.brain.mode)}
`);
      if (s % 40 === 0 && leader.brain.mode === 'hunt' && leader.brain.quarry)
        quarries[leader.brain.quarry] = (quarries[leader.brain.quarry] ?? 0) + 1;
    }
    const xp = heroes.reduce((s, h, i) => s + h.character.experience - xp0[i]!, 0);
    totalXp += xp;
    totalDeaths += deaths;
    totalPots += pots;
    totalHours += (minutes / 60) * size;
    const q = Object.entries(quarries)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([id, n]) => `${id}(n${GAME_DATA.monsters[id]?.level ?? '?'})×${n}`)
      .join(' ');
    lines.push(
      `s${seed}: XP ${Math.round(xp / 1000)}k | mortes ${deaths} | poções ${pots} | junto ${Math.round((partyTicks / (minutes * 240)) * 100)}% | níveis ${heroes.map((h) => h.character.level).join('/')} | caças ${q}`,
    );
  }
  process.stderr.write(
    `${lines.join('\n')}\nTOTAL nv${level} x${size}: XP/h por herói ${Math.round(totalXp / totalHours)} | mortes ${totalDeaths} | poções/h por herói ${Math.round(totalPots / totalHours)}\n`,
  );
});
