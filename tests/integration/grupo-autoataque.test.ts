// Modo "manter distância" do jogador, seguir o líder sem parar ao atacar e o auto-ataque do jogador no grupo.
import { describe, expect, it } from 'vitest';
import { GAME_DATA } from '../../src/data';
import { createCharacter } from '../../src/domain/rules/character';
import { chebyshev } from '../../src/domain/value-objects/position';
import type { HeroEntity, MonsterEntity } from '../../src/game/entities/types';
import { canEnter, placeOccupant, removeOccupant } from '../../src/game/movement/movement';
import { acceptInvite, configureParty, invite, passLeadership } from '../../src/game/social/social';
import type { GameSimulation } from '../../src/game/simulation/GameSimulation';
import { isPz } from '../../src/game/world/GameMap';
import { buildSnapshot } from '../../src/integration/game-ui-bridge/snapshot';
import { advance, makeSim } from '../helpers';

/** Campo aberto (9 × 9 sem obstáculo) longe de áreas protegidas, sem nenhuma criatura viva. */
function openField(sim: GameSimulation): { x: number; y: number } {
  const w = sim.world;
  for (const m of w.monsters.values()) {
    m.alive = false;
    m.respawnAt = Infinity;
  }
  const s0 = w.map.playerStart;
  for (let r = 8; r < 220; r++)
    for (let dy = -r; dy <= r; dy++)
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const cx = s0.x + dx;
        const cy = s0.y + dy;
        let ok = true;
        for (let oy = -4; oy <= 4 && ok; oy++)
          for (let ox = -4; ox <= 4 && ok; ox++)
            ok = canEnter(w, cx + ox, cy + oy, false, 'x') && !isPz(w.map, cx + ox, cy + oy) && !w.map.city[(cy + oy) * w.map.width + cx + ox];
        if (ok) return { x: cx, y: cy };
      }
  throw new Error('sem campo aberto');
}

/** Uma criatura corpo a corpo viva, parada no ponto e mirando `targetId` (vida enorme: a luta não acaba). */
function monsterAt(sim: GameSimulation, x: number, y: number, targetId: string | null): MonsterEntity {
  const w = sim.world;
  const m = [...w.monsters.values()].find((x2) => x2.def.attack.range <= 1 && !x2.alive && !x2.def.elite && x2.def.speed > 0)!;
  m.alive = true;
  m.x = x;
  m.y = y;
  m.hp = 1e6;
  m.homeX = x;
  m.homeY = y;
  m.respawnAt = Infinity;
  m.state = targetId ? 'chasing' : 'idle';
  m.targetId = targetId;
  placeOccupant(w, m as unknown as HeroEntity);
  return m;
}

function heroFor(sim: GameSimulation, id: string, at: { x: number; y: number }): HeroEntity {
  const def = GAME_DATA.heroes[id]!;
  const c = createCharacter(GAME_DATA, { id: def.slotId, name: def.name, vocation: def.vocation, now: 0, position: at });
  return sim.addHero(def, c) as HeroEntity;
}

describe('modo de ataque "manter distância"', () => {
  it('fica a 3 casas da criatura que vem para cima e segue atirando', () => {
    const sim = makeSim('paladin', { seed: 4 });
    const w = sim.world;
    const spot = openField(sim);
    sim.teleportPlayer(spot.x, spot.y);
    sim.setAttackStance('distance');
    expect(buildSnapshot(sim, 0).attackStance).toBe('distance');
    const m = monsterAt(sim, spot.x + 1, spot.y + 1, w.human.id);
    // mais lenta que o jogador (como quem foi atingido por uma flecha que deixa lento)
    m.slowUntil = Infinity;
    m.slowFactor = 0.35;
    sim.setTarget(m.id);
    let far = 0;
    let samples = 0;
    for (let t = 0; t < 12000; t += 100) {
      advance(sim, 100, 50);
      if (t > 2500) {
        samples++;
        if (chebyshev(m, w.human) >= 3) far++;
      }
    }
    expect(far / samples).toBeGreaterThan(0.8);
    expect(w.human.lastAttackAt).toBeGreaterThan(0); // e atirando enquanto se afasta
  });

  it('não entra em beco: com a criatura encostada perto de uma parede, foge para o lado aberto', () => {
    const sim = makeSim('paladin', { seed: 5 });
    const w = sim.world;
    const spot = openField(sim);
    sim.teleportPlayer(spot.x, spot.y);
    sim.setAttackStance('distance');
    const a = monsterAt(sim, spot.x + 1, spot.y, w.human.id);
    const b = monsterAt(sim, spot.x, spot.y + 1, w.human.id);
    for (const m of [a, b]) {
      m.slowUntil = Infinity;
      m.slowFactor = 0.35;
    }
    sim.setTarget(a.id);
    advance(sim, 6000, 50);
    expect(Math.min(chebyshev(a, w.human), chebyshev(b, w.human))).toBeGreaterThanOrEqual(2);
  });

  it('o botão troca seguir → parado → manter distância → seguir e o modo fica salvo no personagem', () => {
    const sim = makeSim('paladin', { seed: 6 });
    sim.setAttackStance('stand');
    expect(buildSnapshot(sim, 0).attackStance).toBe('stand');
    sim.setAttackStance('distance');
    expect(sim.world.human.character.flags.keepDistance).toBe(true);
    expect(sim.world.human.character.flags.standAttack).toBe(false);
    sim.setAttackStance('chase');
    expect(buildSnapshot(sim, 0).attackStance).toBe('chase');
  });
});

describe('jogador seguindo o líder', () => {
  function followSetup(seed: number) {
    const sim = makeSim('knight', { seed });
    const w = sim.world;
    const spot = openField(sim);
    sim.teleportPlayer(spot.x, spot.y);
    const h = heroFor(sim, 'boladex', { x: spot.x - 2, y: spot.y });
    invite(w, w.human.id, h.id);
    acceptInvite(w, h.id, w.human.id);
    configureParty(w, w.human.id, { formation: 'follow' });
    passLeadership(w, w.human.id, h.id);
    configureParty(w, h.id, { formation: 'follow' });
    return { sim, w, h, spot };
  }

  it('atacando, não para de seguir: o líder anda e o jogador vai junto', () => {
    const { sim, w, h, spot } = followSetup(7);
    const m = monsterAt(sim, spot.x + 2, spot.y + 2, null);
    m.slowUntil = Infinity;
    m.slowFactor = 0;
    sim.setTarget(m.id);
    advance(sim, 1500, 50);
    // o líder se afasta para longe da criatura
    h.brain.mode = 'social';
    removeOccupant(w, h);
    h.x = spot.x - 6;
    h.y = spot.y;
    placeOccupant(w, h);
    h.brain.nextThinkAt = Infinity; // fica parado onde está
    advance(sim, 5000, 50);
    expect(chebyshev(h, w.human)).toBeLessThanOrEqual(4);
  });

  it('auto-ataque ligado: sem tocar em nada, ataca o alvo do líder (e respeita desligar)', () => {
    const { sim, w, h, spot } = followSetup(8);
    const m = monsterAt(sim, spot.x - 1, spot.y + 2, null);
    m.slowUntil = Infinity;
    m.slowFactor = 0;
    h.brain.nextThinkAt = Infinity;
    h.targetId = m.id;
    // desligado: o jogador não escolhe ninguém
    advance(sim, 2000, 50);
    expect(w.human.targetId).toBeNull();
    sim.setAuto({ partyAutoAttack: true });
    expect(buildSnapshot(sim, 0).party?.autoAttack).toBe(true);
    advance(sim, 2000, 50);
    expect(w.human.targetId).toBe(m.id);
    // dinâmica "alvo do líder": o líder larga o alvo e o jogador também
    configureParty(w, h.id, { targeting: 'leader' });
    h.targetId = null;
    advance(sim, 1000, 50);
    expect(w.human.targetId).toBeNull();
  });

  it('auto-ataque não age quando você é o líder', () => {
    const sim = makeSim('knight', { seed: 9 });
    const w = sim.world;
    const spot = openField(sim);
    sim.teleportPlayer(spot.x, spot.y);
    const h = heroFor(sim, 'boladex', { x: spot.x - 2, y: spot.y });
    invite(w, w.human.id, h.id);
    acceptInvite(w, h.id, w.human.id);
    sim.setAuto({ partyAutoAttack: true });
    monsterAt(sim, spot.x + 1, spot.y, w.human.id);
    advance(sim, 1500, 50);
    expect(w.human.targetId).toBeNull();
  });
});
