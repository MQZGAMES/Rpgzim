import { describe, expect, it } from 'vitest';
import { GAME_DATA as D } from '../../src/data';
import { createCharacter } from '../../src/domain/rules/character';
import { applySkillDeathLoss, magicFromManaSpent, magicManaSpent, trainSkill, triesForNextLevel } from '../../src/domain/rules/skills';
import { computeStats, magicPowerFor } from '../../src/domain/rules/stats';
import { MAGIC_CURVE_FLAG, migrateMagicCurve, parseSave, toSaveFile } from '../../src/game/persistence/saveSchema';
import type { VocationId } from '../../src/domain/value-objects/ids';

const voc = (v: VocationId) => D.vocations[v];
const manaFor = (v: VocationId, ml: number) => magicManaSpent({ level: ml, tries: 0 }, voc(v).skillMultipliers.magic, D.balance, voc(v).magicGrowth);
const mlFor = (v: VocationId, mana: number) => magicFromManaSpent(mana, voc(v).skillMultipliers.magic, D.balance, voc(v).magicGrowth).level;

describe('curva de Magic Level pela mana gasta', () => {
  it('metas: mago 100, Paladin 25 e Knight 15 custam mais de 1 milhão de mana; Paladin e Knight bem acima do mago por ponto', () => {
    expect(manaFor('sorcerer', 100)).toBeGreaterThan(6e6);
    expect(manaFor('sorcerer', 100)).toBeLessThan(9e6);
    expect(manaFor('paladin', 25)).toBeGreaterThan(1e6);
    expect(manaFor('knight', 15)).toBeGreaterThan(1e6);
    // com a mana que leva o mago ao ML 50, o Paladin fica abaixo de 25 e o Knight abaixo de 15
    const m = manaFor('sorcerer', 50);
    expect(mlFor('paladin', m)).toBeLessThan(25);
    expect(mlFor('knight', m)).toBeLessThan(15);
  });

  it('não tem teto: passa de 150 e cada nível custa mais que o anterior', () => {
    const r = trainSkill('magic', { level: 150, tries: 0 }, 1e15, 1, D.balance, 1.05);
    expect(r.state.level).toBeGreaterThan(150);
    for (const v of ['sorcerer', 'paladin', 'knight'] as const) {
      const a = triesForNextLevel('magic', 30, voc(v).skillMultipliers.magic, D.balance, voc(v).magicGrowth);
      const b = triesForNextLevel('magic', 31, voc(v).skillMultipliers.magic, D.balance, voc(v).magicGrowth);
      expect(b).toBeGreaterThan(a);
    }
  });

  it('poder mágico: ML × peso + base da vocação, e é o que as magias usam', () => {
    const c = createCharacter(D, { id: 'k', name: 'Teste', vocation: 'knight', now: 0, position: { x: 0, y: 0 } });
    c.skills.magic.level = 10;
    const s = computeStats(D, c, []);
    expect(s.magicLevel).toBe(10);
    expect(s.magicPower).toBeCloseTo(magicPowerFor(10, voc('knight')));
    expect(s.magicPower).toBeGreaterThan(10);
  });

  it('morte tira o treino pela curva da vocação', () => {
    const v = voc('knight');
    const need = triesForNextLevel('magic', 10, v.skillMultipliers.magic, D.balance, v.magicGrowth);
    const after = applySkillDeathLoss('magic', { level: 10, tries: need * 0.5 }, 0.25, v.skillMultipliers.magic, D.balance, v.magicGrowth);
    expect(after.level).toBe(10);
    expect(after.tries).toBeCloseTo(need * 0.25, -1);
  });
});

describe('conversão dos personagens existentes', () => {
  const legacy = (v: VocationId, ml: number) => {
    const c = createCharacter(D, { id: 'x', name: 'Antigo', vocation: v, now: 0, position: { x: 0, y: 0 } });
    delete c.flags[MAGIC_CURVE_FLAG];
    c.skills.magic = { level: ml, tries: 0 };
    return c;
  };

  it('preserva a mana já gasta e reescala o ML (uma vez só)', () => {
    const old = { mult: 1, growth: 1.18 };
    const s = legacy('sorcerer', 50);
    const spent = magicManaSpent({ level: 50, tries: 0 }, old.mult, { ...D.balance, magic: { ...D.balance.magic, baseMana: 60 } }, old.growth);
    migrateMagicCurve(D, s);
    expect(s.flags[MAGIC_CURVE_FLAG]).toBe(true);
    expect(s.skills.magic.level).toBeGreaterThan(60);
    expect(Math.abs(manaFor('sorcerer', s.skills.magic.level) + s.skills.magic.tries - spent)).toBeLessThan(2);
    const once = { ...s.skills.magic };
    migrateMagicCurve(D, s);
    expect(s.skills.magic).toEqual(once);
  });

  it('Knight e Paladin descem para a escala nova sem perder poder mágico relevante', () => {
    const k = legacy('knight', 18);
    const before = 18;
    migrateMagicCurve(D, k);
    expect(k.skills.magic.level).toBeLessThan(10);
    expect(Math.abs(magicPowerFor(k.skills.magic.level, voc('knight')) - before)).toBeLessThan(2.5);
    const p = legacy('paladin', 25);
    migrateMagicCurve(D, p);
    expect(p.skills.magic.level).toBeLessThan(18);
    expect(Math.abs(magicPowerFor(p.skills.magic.level, voc('paladin')) - 25)).toBeLessThan(2.5);
  });

  it('save antigo é convertido ao carregar; personagem novo não', () => {
    const old = legacy('druid', 30);
    const loaded = parseSave(D, JSON.parse(JSON.stringify(toSaveFile(old)))).character;
    expect(loaded.flags[MAGIC_CURVE_FLAG]).toBe(true);
    expect(loaded.skills.magic.level).not.toBe(30);
    const fresh = createCharacter(D, { id: 'n', name: 'Novo', vocation: 'druid', now: 0, position: { x: 0, y: 0 } });
    fresh.skills.magic = { level: 30, tries: 5 };
    const kept = parseSave(D, JSON.parse(JSON.stringify(toSaveFile(fresh)))).character;
    expect(kept.skills.magic).toEqual({ level: 30, tries: 5 });
  });
});
