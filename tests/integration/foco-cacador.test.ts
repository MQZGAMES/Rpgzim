// Foco do Caçador (dez/2026): o ataque básico causa o dobro de dano (+100%) por 2 minutos.
import { describe, expect, it } from 'vitest';
import { GAME_DATA } from '../../src/data';
import { advance, makeSim } from '../helpers';

describe('Foco do Caçador', () => {
  it('dá +100% de dano no ataque básico por 2 minutos', () => {
    expect(GAME_DATA.spells.hunters_focus!.buff).toEqual({ kind: 'basicDamage', value: 1, durationMs: 120000 });
    const sim = makeSim('paladin', { seed: 4 });
    for (const m of sim.world.monsters.values()) {
      m.alive = false;
      m.respawnAt = Infinity;
    }
    const p = sim.world.player;
    p.character.level = 20;
    p.character.skills.magic.level = 12;
    p.stats = { ...p.stats, magicLevel: 12, maxMana: 999 };
    p.character.mana = 999;
    expect(p.stats.basicDamageBonus).toBe(0);
    expect(sim.castSpell('hunters_focus')).toBe(true);
    expect(p.stats.basicDamageBonus).toBe(1);
    advance(sim, 110000, 250);
    expect(p.stats.basicDamageBonus).toBe(1); // ainda ativo perto dos 2 min
    advance(sim, 12000, 250);
    expect(p.stats.basicDamageBonus).toBe(0);
  });
});


