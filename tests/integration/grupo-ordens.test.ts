// Painel do grupo (dez/2026): formação (seguir / livre / segurar posição), dinâmica de caça (só o alvo do líder; líder
// e autodefesa; mais próximo; lurar), ordem aos heróis (suicida / recarregar) e modo de ataque (econômico / extremo).
// E mais: modo PK por personagem (desligado até decidir atacar), caveira vermelha + 1 só revida, vingança uma vez,
// membro do grupo que morre compra poção antes de voltar, e quem fica sem poção corre para a vila.
import { describe, expect, it } from 'vitest';
import { GAME_DATA } from '../../src/data';
import { createCharacter } from '../../src/domain/rules/character';
import { chebyshev } from '../../src/domain/value-objects/position';
import type { HeroEntity, MonsterEntity } from '../../src/game/entities/types';
import { heroHelpers, updateHeroBrain } from '../../src/game/ai/heroBrain';
import { rememberKill, worstKiller } from '../../src/game/ai/heroSession';
import { canEnter, placeOccupant, removeOccupant } from '../../src/game/movement/movement';
import {
  acceptInvite,
  configureParty,
  invite,
  isPkArmed,
  lureTankId,
  pkIntends,
  type PartySetting,
} from '../../src/game/social/social';
import type { GameSimulation } from '../../src/game/simulation/GameSimulation';
import { asActor, type World } from '../../src/game/simulation/World';
import { isPz } from '../../src/game/world/GameMap';
import { advance, makeSim } from '../helpers';

const D = GAME_DATA;

function addHero(sim: GameSimulation, id: string, level = 20, magic = 0): HeroEntity {
  const def = D.heroes[id]!;
  const c = createCharacter(D, { id: def.slotId, name: def.name, vocation: def.vocation, now: 0, position: sim.world.map.playerStart });
  c.level = level;
  if (magic) c.skills.magic.level = magic;
  c.gold = 3000;
  c.inventory[0] = { itemId: 'potion_health', count: 40 };
  const h = sim.addHero(def, c) as HeroEntity;
  h.character.health = h.stats.maxHealth;
  h.character.mana = h.stats.maxMana;
  return h;
}

/** Campo aberto longe da vila, sem criaturas. */
function field(w: World): { x: number; y: number } {
  for (const m of w.monsters.values()) {
    m.alive = false;
    m.respawnAt = Infinity;
  }
  const s = w.map.playerStart;
  const free = (x: number, y: number) => canEnter(w, x, y, false, 'x') && !isPz(w.map, x, y) && !w.map.city[y * w.map.width + x];
  for (let r = 30; r < 100; r++)
    for (let dy = -r; dy <= r; dy += 3) {
      const x = s.x + r;
      const y = s.y + dy;
      let ok = true;
      for (let k = -4; k <= 8 && ok; k++) for (let j = -3; j <= 3 && ok; j++) ok = free(x + k, y + j);
      if (ok) return { x, y };
    }
  throw new Error('sem campo');
}

function put(w: World, a: { id: string; x: number; y: number }, x: number, y: number) {
  removeOccupant(w, a as never);
  a.x = x;
  a.y = y;
  placeOccupant(w, a as never);
}

/** Uma criatura viva, parada em (x, y). */
function monsterAt(w: World, x: number, y: number, id = 'wolf'): MonsterEntity {
  const m = [...w.monsters.values()].find((mm) => mm.def.id === id && !mm.alive && mm.respawnAt === Infinity)!;
  m.alive = true;
  m.hp = m.def.health;
  m.state = 'idle';
  m.targetId = null;
  put(w, m, x, y);
  m.homeX = x;
  m.homeY = y;
  return m;
}

function group(sim: GameSimulation, heroes: HeroEntity[], patch: PartySetting = {}) {
  const w = sim.world;
  for (const h of heroes) {
    invite(w, w.human.id, h.id);
    acceptInvite(w, h.id, w.human.id);
  }
  configureParty(w, w.human.id, { formation: 'follow', ...patch });
}

const think = (w: World, h: HeroEntity) =>
  asActor(w, h, () => {
    h.brain.nextThinkAt = 0;
    updateHeroBrain(w, h);
  });

describe('dinâmica de caça', () => {
  it('só o alvo do líder: ignora a criatura que bate nele', () => {
    const sim = makeSim('knight', { seed: 3 });
    const w = sim.world;
    const at = field(w);
    const h = addHero(sim, 'boladex');
    group(sim, [h], { targeting: 'leader' });
    sim.teleportPlayer(at.x, at.y);
    put(w, h, at.x + 2, at.y);
    const biter = monsterAt(w, at.x + 3, at.y);
    biter.targetId = h.id;
    biter.state = 'chasing';
    for (let i = 0; i < 6; i++) {
      think(w, h);
      advance(sim, 300, 50);
    }
    expect(h.targetId).not.toBe(biter.id);
  });

  it('líder e autodefesa: revida em quem bate nele', () => {
    const sim = makeSim('knight', { seed: 3 });
    const w = sim.world;
    const at = field(w);
    const h = addHero(sim, 'boladex');
    group(sim, [h], { targeting: 'leaderDefend' });
    sim.teleportPlayer(at.x, at.y);
    put(w, h, at.x + 2, at.y);
    const biter = monsterAt(w, at.x + 3, at.y);
    biter.targetId = h.id;
    biter.state = 'chasing';
    let hit = false;
    for (let i = 0; i < 10 && !hit; i++) {
      think(w, h);
      advance(sim, 300, 50);
      hit = h.targetId === biter.id;
    }
    expect(hit).toBe(true);
  });

  it('lurar: quem puxa é o Knight herói; os outros ficam parados', () => {
    const sim = makeSim('druid', { seed: 4 });
    const w = sim.world;
    const at = field(w);
    const knight = addHero(sim, 'boladex');
    const mage = addHero(sim, 'maguim');
    group(sim, [knight, mage], { targeting: 'lure' });
    expect(lureTankId(w, w.social.party!)).toBe(knight.id);
    sim.teleportPlayer(at.x, at.y);
    put(w, mage, at.x + 2, at.y + 2);
    put(w, knight, at.x + 2, at.y - 2);
    const start = { x: mage.x, y: mage.y };
    sim.walkTo(at.x - 6, at.y);
    for (let i = 0; i < 10; i++) {
      think(w, mage);
      advance(sim, 300, 50);
    }
    expect(chebyshev(mage, start)).toBeLessThanOrEqual(1);
  });

  it('sem Knight, lura o membro mais forte que não é o líder', () => {
    const sim = makeSim('druid', { seed: 4 });
    const w = sim.world;
    const weak = addHero(sim, 'maguim', 10);
    const strong = addHero(sim, 'distanciado', 30);
    group(sim, [weak, strong], { targeting: 'lure' });
    expect(lureTankId(w, w.social.party!)).toBe(strong.id);
  });
});

describe('ordem aos heróis', () => {
  function dry(supply: 'suicide' | 'restock') {
    const sim = makeSim('knight', { seed: 5 });
    const w = sim.world;
    const at = field(w);
    const h = addHero(sim, 'maguim');
    h.character.inventory = h.character.inventory.map((st) => (st?.itemId.startsWith('potion_') ? null : st));
    group(sim, [h], { supply });
    sim.teleportPlayer(at.x, at.y);
    put(w, h, at.x + 2, at.y);
    h.brain.mode = 'follow';
    for (let i = 0; i < 3; i++) think(w, h);
    return h;
  }

  it('recarregar: sem poção, vai à vila repor e volta', () => {
    expect(dry('restock').brain.mode).toBe('town');
  });

  it('suicida: fica no grupo mesmo sem poção (só avisa)', () => {
    expect(dry('suicide').brain.mode).toBe('follow');
  });
});

describe('modo de ataque', () => {
  it('extremo gasta mais mana que o econômico contra a mesma criatura fácil', () => {
    const spent = (attackMode: 'economic' | 'extreme') => {
      const sim = makeSim('knight', { seed: 6 });
      const w = sim.world;
      const at = field(w);
      const h = addHero(sim, 'maguim', 30, 30);
      group(sim, [h], { attackMode });
      put(w, h, at.x, at.y);
      const m = monsterAt(w, at.x + 3, at.y, 'slime');
      asActor(w, h, () => {
        sim.setTarget(m.id);
        heroHelpers.fightSpells(w, h, m);
      });
      return h.stats.maxMana - h.character.mana;
    };
    expect(spent('extreme')).toBeGreaterThan(spent('economic'));
  });
});

describe('PK', () => {
  it('o modo PK começa desligado: magia de área não acerta quem você não mirou; mirar liga', () => {
    const sim = makeSim('sorcerer', { seed: 7 });
    const w = sim.world;
    sim.setPvp(true);
    const h = addHero(sim, 'boladex');
    expect(isPkArmed(w, w.human.id)).toBe(false);
    expect(pkIntends(w, w.human.id, h.id)).toBe(false);
    const at = field(w);
    sim.teleportPlayer(at.x, at.y);
    put(w, h, at.x + 1, at.y);
    sim.setTarget(h.id);
    expect(isPkArmed(w, w.human.id)).toBe(true);
  });

  it('com 4 mortes injustas (caveira vermelha + 1) só ataca quem o atacou', () => {
    const sim = makeSim('knight', { seed: 8 });
    const w = sim.world;
    sim.setPvp(true);
    const h = addHero(sim, 'boladex');
    const v = addHero(sim, 'maguim');
    const at = field(w);
    put(w, h, at.x, at.y);
    put(w, v, at.x + 2, at.y);
    w.social.unjust.set(h.id, [w.now, w.now, w.now, w.now]);
    expect(asActor(w, h, () => heroHelpers.startPk(w, h, v.id, 'greed'))).toBe(false);
    w.social.aggressions.set(`${v.id}>${h.id}`, w.now);
    expect(asActor(w, h, () => heroHelpers.startPk(w, h, v.id, 'revenge'))).toBe(true);
  });

  it('a vingança é uma só: depois da briga, esquece a rixa e a conta', () => {
    const sim = makeSim('knight', { seed: 9 });
    const w = sim.world;
    sim.setPvp(true);
    const h = addHero(sim, 'boladex');
    const v = addHero(sim, 'maguim');
    const at = field(w);
    put(w, h, at.x, at.y);
    put(w, v, at.x + 2, at.y);
    rememberKill(w, h.id, v.id, w.now);
    h.brain.grudge = { id: v.id, until: w.now + 60000 };
    expect(asActor(w, h, () => heroHelpers.startPk(w, h, v.id, 'revenge'))).toBe(true);
    asActor(w, h, () => heroHelpers.setMode(w, h, 'decide'));
    expect(h.brain.grudge).toBeNull();
    expect(worstKiller(w, h.id)).toBeNull();
  });
});

describe('morte e fuga', () => {
  it('membro do grupo que morre compra poção antes de voltar', () => {
    const sim = makeSim('knight', { seed: 10 });
    const w = sim.world;
    const h = addHero(sim, 'maguim');
    group(sim, [h]);
    h.character.inventory = h.character.inventory.map((st) => (st?.itemId.startsWith('potion_') ? null : st));
    asActor(w, h, () => {
      h.character.health = 0;
      h.dead = true;
    });
    think(w, h);
    w.now += 6000;
    think(w, h);
    expect(h.dead).toBe(false);
    expect(h.brain.mode).toBe('town');
  });

  it('sem poção nenhuma e com criatura em cima, corre para a vila (sozinho)', () => {
    const sim = makeSim('knight', { seed: 11 });
    const w = sim.world;
    const at = field(w);
    const h = addHero(sim, 'distanciado'); // (mago com mana se cura sozinho e fica)
    h.character.inventory = h.character.inventory.map((st) => (st?.itemId.startsWith('potion_') ? null : st));
    put(w, h, at.x, at.y);
    const m = monsterAt(w, at.x + 1, at.y);
    m.targetId = h.id;
    m.state = 'chasing';
    h.brain.mode = 'hunt';
    asActor(w, h, () => heroHelpers.survive(w, h));
    expect(h.brain.mode).toBe('retreat');
    expect(h.brain.dryRun).toBe(true);
  });
});
