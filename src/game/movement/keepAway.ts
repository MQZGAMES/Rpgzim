// Manter distância: o passo de quem luta de longe (o jogador no modo "manter distância" e os heróis atiradores).
// Procura, numa busca curta (até 4 passos, diagonais valendo, sem cortar quina), a casa que fica longe das criaturas
// corpo a corpo, com saídas em volta (nada de entrar em beco ou canto: é assim que se cai num trap) e com o alvo ainda
// ao alcance e à vista. Anda o primeiro passo do melhor caminho; o caminho não passa encostado numa criatura.
import { chebyshev } from '../../domain/value-objects/position';
import { hasLineOfSight } from '../combat/combat';
import type { MonsterEntity, PlayerEntity } from '../entities/types';
import type { World } from '../simulation/World';
import { isPz, isSolid } from '../world/GameMap';
import { actorSpeed, chaseStep } from './follow';
import { canEnter, tryStep } from './movement';

/** Modo de ataque do jogador: seguir o alvo, atacar parado ou manter distância. */
export type AttackStance = 'chase' | 'stand' | 'distance';

export interface KeepAwayOptions {
  /** Criaturas de quem fugir (as corpo a corpo que vêm para cima). */
  threats: readonly { x: number; y: number }[];
  /** Distância desejada (casas) das ameaças. */
  gap: number;
  /** Alvo que deve continuar ao alcance (opcional). */
  target?: { x: number; y: number } | null;
  /** Alcance da arma/magia. */
  range: number;
  /** Ponto de referência para não se afastar demais (o líder do grupo, a área da caça). */
  anchor?: { x: number; y: number; leash: number } | null;
  /** Até quantos passos procurar. */
  depth?: number;
}

const DIRS: readonly [number, number][] = [
  [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1],
];

/** Pode pisar na casa vizinha (sem cortar quina de parede na diagonal)? Área protegida não conta como fuga. */
function passable(w: World, p: PlayerEntity, from: { x: number; y: number }, dx: number, dy: number): boolean {
  const x = from.x + dx;
  const y = from.y + dy;
  if (!canEnter(w, x, y, false, p.id) || isPz(w.map, x, y)) return false;
  if (dx && dy && (isSolid(w.map, from.x + dx, from.y) || isSolid(w.map, from.x, from.y + dy))) return false;
  return true;
}

/** Saídas livres em volta da casa (quantas direções dá para continuar correndo). */
function openAround(w: World, p: PlayerEntity, at: { x: number; y: number }): number {
  let n = 0;
  for (const [dx, dy] of DIRS) if (passable(w, p, at, dx, dy)) n++;
  return n;
}

/** Nota de uma casa: longe das ameaças, com saídas, alvo ao alcance e perto da âncora. */
function scoreTile(w: World, p: PlayerEntity, at: { x: number; y: number }, o: KeepAwayOptions, steps: number): number {
  const gap = o.threats.length ? Math.min(...o.threats.map((m) => chebyshev(m, at))) : o.gap + 1;
  const open = openAround(w, p, at);
  let s = Math.min(gap, o.gap + 1) * 3 + Math.min(open, 6) * 0.45 - steps * 0.25;
  if (gap <= 1) s -= 8; // encostado: é o que se quer evitar
  if (open <= 2) s -= 2.5; // beco/canto: a próxima criatura fecha a saída
  if (o.target) {
    const d = chebyshev(o.target, at);
    if (d > o.range) s -= 1.5 + (d - o.range) * 0.5;
    else if (!hasLineOfSight(w, at, o.target)) s -= 1.2;
  }
  if (o.anchor && chebyshev(o.anchor, at) > o.anchor.leash) s -= 2 + (chebyshev(o.anchor, at) - o.anchor.leash);
  return s;
}

/**
 * Um passo para manter distância. Retorna true se andou. Só anda quando há uma casa claramente melhor que a atual
 * (quem está bem posicionado fica parado atirando).
 */
export function keepAwayStep(w: World, p: PlayerEntity, o: KeepAwayOptions): boolean {
  const depth = o.depth ?? 4;
  const here = scoreTile(w, p, p, o, 0);
  const seen = new Set<string>([`${p.x},${p.y}`]);
  let frontier: { x: number; y: number; first: [number, number] }[] = [];
  let best: { score: number; first: [number, number] } | null = null;
  for (const [dx, dy] of DIRS) {
    if (!passable(w, p, p, dx, dy)) continue;
    const n = { x: p.x + dx, y: p.y + dy, first: [dx, dy] as [number, number] };
    seen.add(`${n.x},${n.y}`);
    frontier.push(n);
  }
  for (let step = 1; step <= depth && frontier.length; step++) {
    const next: typeof frontier = [];
    for (const n of frontier) {
      const sc = scoreTile(w, p, n, o, step);
      if (!best || sc > best.score) best = { score: sc, first: n.first };
      // o caminho não atravessa casas encostadas numa ameaça (seria tomar o golpe no meio da fuga)
      if (step === depth || o.threats.some((m) => chebyshev(m, n) <= 1)) continue;
      for (const [dx, dy] of DIRS) {
        const k = `${n.x + dx},${n.y + dy}`;
        if (seen.has(k) || !passable(w, p, n, dx, dy)) continue;
        seen.add(k);
        next.push({ x: n.x + dx, y: n.y + dy, first: n.first });
      }
    }
    frontier = next;
  }
  if (!best || best.score <= here + 0.4) return false;
  const [dx, dy] = best.first;
  p.path = null;
  p.pathGoal = null;
  if (tryStep(w, p, dx, dy, actorSpeed(w, p), false)) return true;
  // a casa acabou de ser ocupada: qualquer outra vizinha que melhore
  const alt = DIRS.filter(([ax, ay]) => passable(w, p, p, ax, ay))
    .map(([ax, ay]) => ({ ax, ay, s: scoreTile(w, p, { x: p.x + ax, y: p.y + ay }, o, 1) }))
    .filter((c) => c.s > here + 0.4)
    .sort((a, c) => c.s - a.s);
  for (const c of alt) if (tryStep(w, p, c.ax, c.ay, actorSpeed(w, p), false)) return true;
  return false;
}

/** Criaturas corpo a corpo vindo para cima do personagem (ou do alvo dele, se for corpo a corpo). */
export function meleeThreats(w: World, p: PlayerEntity, radius = 7): MonsterEntity[] {
  return [...w.monsters.values()].filter(
    (m) =>
      m.alive &&
      m.def.attack.range <= 2 &&
      chebyshev(m, p) <= radius &&
      (m.targetId === p.id || chebyshev(m, p) <= 2) &&
      !isPz(w.map, m.x, m.y),
  );
}

/** Distância (casas) que o modo "manter distância" do jogador guarda do alvo. */
export const KEEP_DISTANCE = 3;

/**
 * Modo de ataque "manter distância" (jogador): a cada passo da simulação (resposta imediata) fica a KEEP_DISTANCE casas
 * do alvo — recua de quem chega perto (diagonais valendo, longe de becos, sem perder o alvo da mira) e, longe demais ou
 * sem linha de visão, se aproxima só até a distância certa. Retorna true se andou.
 */
export function keepDistanceTick(
  w: World,
  p: PlayerEntity,
  t: MonsterEntity | PlayerEntity,
  noChase: boolean,
  anchor?: { x: number; y: number; leash: number } | null,
): boolean {
  const spellOnly = !p.character.equipment.mainHand && p.character.vocation !== 'knight';
  const range = spellOnly ? 4 : Math.max(1, p.stats.weapon.range);
  const want = KEEP_DISTANCE;
  const threats: { x: number; y: number }[] = meleeThreats(w, p);
  // o próprio alvo conta como ameaça se bate de perto (criatura corpo a corpo ou outro personagem)
  const meleeTarget = t.kind === 'monster' ? t.alive && t.def.attack.range <= 2 : !t.dead;
  if (meleeTarget && !threats.includes(t)) threats.push(t);
  const near = threats.length ? Math.min(...threats.map((m) => chebyshev(m, p))) : Infinity;
  if (near < want) return keepAwayStep(w, p, { threats, gap: want, target: t, range: Math.max(range, want), anchor });
  if (noChase) return false;
  const d = chebyshev(t, p);
  const reach = Math.max(want, range);
  if (d > reach) return chaseStep(w, p, t, reach);
  if (!hasLineOfSight(w, p, t)) return chaseStep(w, p, t, Math.max(1, d - 1));
  return false;
}
