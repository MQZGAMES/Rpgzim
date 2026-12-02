// Interação entre personagens-jogadores (humano e heróis): grupo e PK.
// - Grupo: convite (expira), aceitar/recusar, sair, remover, passar liderança; XP dividida igualmente.
// - PK (estilo Tibia): só com a permissão de PK do mundo ligada, fora de áreas protegidas e nunca entre membros
//   do grupo. Atacar quem não tem caveira dá caveira branca; um terceiro que ataca uma caveira branca sem ter sido
//   atacado por ela fica com caveira amarela (quem revida contra o agressor não ganha nada); 3 mortes injustas em
//   24 h dão caveira vermelha (24 h). Quem ataca fica com PZ lock (2 min; 5 min se matar) e as caveiras branca e
//   amarela duram exatamente o PZ lock. A morte conta para quem deu o MAIOR dano e também o último golpe.
import { chebyshev } from '../../domain/value-objects/position';
import { isPz } from '../world/GameMap';
import type { PlayerEntity } from '../entities/types';
import type { World } from '../simulation/World';
import { allActors, message } from '../simulation/World';

/** Formação: seguir o líder, livre (cada um no seu plano) ou segurar posição (todos parados onde estão). */
export type PartyFormation = 'free' | 'follow' | 'hold';
/**
 * Dinâmica de caça: só o alvo do líder; o alvo do líder e quem o atacar (autodefesa); cada um a criatura mais próxima;
 * ou lurar (o grupo fica parado e o Knight — ou, sem ele, o membro mais forte que não é o líder — puxa as criaturas).
 */
export type PartyTargeting = 'leader' | 'leaderDefend' | 'nearest' | 'lure';
/** Ordem aos heróis: suicida (fica no grupo mesmo sem poção, só avisa) ou recarregar (vai à vila e volta). */
export type PartySupply = 'suicide' | 'restock';
/** Modo de ataque: econômico (a magia mais eficiente por mana) ou extremo (o que mata mais rápido, gastando mana). */
export type PartyAttackMode = 'economic' | 'extreme';

export interface Party {
  leaderId: string;
  members: string[];
  /** Livre: cada um segue seu plano; seguir: todos andam perto do líder; fila: em fila atrás do líder. */
  formation: PartyFormation;
  /** Dinâmica de caça (ver PartyTargeting). */
  targeting: PartyTargeting;
  /** Ordem aos heróis: o que fazem quando as poções acabam. */
  supply?: PartySupply;
  /** Modo de ataque dos heróis. */
  attackMode?: PartyAttackMode;
  /** Membros podem se atacar (treino ou duelo), sem caveira nem perda de ouro. */
  friendlyFire: boolean;
  /** Com o ataque entre membros liberado: treino (param com 50% de vida e esperam o outro se curar) ou duelo (até morrer). */
  sparMode?: 'training' | 'duel';
  /** Últimas posições do líder (para a formação em fila). */
  trail: { x: number; y: number }[];
  /** Rodízio do loot: índice (em `members`) de quem recebe os itens da próxima criatura. */
  lootTurn?: number;
  /** Grupo de uma guilda (guerra de guildas): fixo, ninguém entra nem sai por convite. */
  guild?: 0 | 1;
}

export interface PartyInvite {
  fromId: string;
  toId: string;
  expiresAt: number;
}

export interface SocialState {
  /** Relógio de PK em ms. No jogo é o relógio real (Date.now): caveira e PZ lock passam mesmo com o jogo pausado ou fechado. */
  clock?: () => number;
  /** Grupo do jogador humano (com ele dentro). */
  party: Party | null;
  /** Grupos só de heróis (sem jogador): formam-se e desfazem-se sozinhos. */
  heroParties: Party[];
  invites: PartyInvite[];
  /** Permissão de PK (ligada pelo jogador). */
  pvp: boolean;
  /**
   * PvP Enforced: com o PK ligado, todos podem se matar sem caveira, morte injusta nem vingança (fica só o PZ lock de
   * combate). As perdas normais da morte continuam.
   */
  enforced: boolean;
  /** Caveira de cada personagem: tipo e até quando. */
  skulls: Map<string, SkullState>;
  /** PZ lock: até quando o personagem não pode entrar em áreas protegidas. */
  pzLocks: Map<string, number>;
  /** Mortes injustas (vítima sem caveira) de cada personagem: instantes, para a caveira vermelha. */
  unjust: Map<string, number[]>;
  /** Dano recebido por cada personagem (de quem e quanto): decide quem matou (maior dano + último golpe). */
  damageLog: Map<string, { id: string; amount: number; at: number }[]>;
  /** Último ataque de A em B: chave `${atacante}>${vitima}` -> instante. */
  aggressions: Map<string, number>;
  /** Vingança: `${vitima}>${assassino}` -> até quando a vítima de uma morte injusta pode revidar sem caveira. */
  revenge: Map<string, number>;
  /** Modo guerra: todos contra todos ou duas guildas (ver atWar, isWarEnemy). */
  war: WarState;
  /**
   * Modo PK de cada personagem: até quando ele está "armado" para atacar gente. Todos começam com o modo PK desligado
   * (nada de acertar alguém sem querer, numa magia de área por exemplo); liga quando ele decide atacar alguém (mira um
   * personagem) e se renova a cada ataque. Defender-se de quem o atacou vale sempre.
   */
  pkArmed?: Map<string, number>;
}

/**
 * Modo guerra (escolhido nas configurações): o PK vale para todos, com as regras normais de caveira e PZ lock (a guerra
 * tem prejuízo de verdade: morte injusta, caveira vermelha, saco de morte).
 * - 'ffa': cada um por si — só o grupo do momento é aliado (e grupo de heróis pode trair);
 * - 'guilds': Red e Blue, equilibradas em gente e nível; cada guilda é um grupo fixo.
 */
export type WarMode = 'off' | 'ffa' | 'guilds';
export interface WarState {
  mode: WarMode;
  /** Guilda (0 ou 1) de cada personagem, por id da entidade. Só vale em 'guilds'. */
  guilds: Map<string, 0 | 1>;
  /** Próxima conferência dos grupos das guildas (quem entrou ou saiu do mundo). */
  nextSyncAt?: number;
}
export const GUILD_NAMES = ['Red', 'Blue'] as const;

/** Tipo de mundo: sem PvP, PvP (ataques com caveiras) ou PvP Enforced (ataques sem caveiras). */
export type WorldPvpMode = 'off' | 'pvp' | 'enforced';

export function worldPvpMode(w: World): WorldPvpMode {
  return !w.social.pvp ? 'off' : w.social.enforced ? 'enforced' : 'pvp';
}

export function newSocialState(pvp = false, war: WarMode = 'off', enforced = false): SocialState {
  return {
    enforced,
    war: { mode: war, guilds: new Map() },
    party: null,
    heroParties: [],
    invites: [],
    pvp: pvp || war !== 'off',
    skulls: new Map(),
    pzLocks: new Map(),
    unjust: new Map(),
    damageLog: new Map(),
    aggressions: new Map(),
    revenge: new Map(),
  };
}

/** Hora usada pelas regras de PK: relógio real no jogo (a caveira vermelha de 24 h conta com o jogo fechado); nos testes, o tempo da simulação. */
export function pkNow(w: World): number {
  return w.social.clock ? w.social.clock() : w.now;
}

export type SkullKind = 'white' | 'yellow' | 'red';
export interface SkullState {
  kind: SkullKind;
  until: number;
}

export const INVITE_MS = 60000;
/** PZ lock ao atacar outro personagem e ao matá-lo. */
export const PZ_LOCK_ATTACK_MS = 2 * 60000;
export const PZ_LOCK_KILL_MS = 5 * 60000;
/** Caveira vermelha: 24 h. As brancas e amarelas duram o mesmo que o PZ lock. */
export const RED_SKULL_MS = 24 * 3600000;
/** Só o dano recebido nesta janela conta para decidir quem matou. */
export const KILL_CREDIT_MS = 60000;
/** Com menos que isto para acabar o PZ lock/caveira, qualquer combate (com personagem, NPC ou criatura) renova para este valor. */
export const SKULL_RENEW_MS = 30000;
/** 3 mortes injustas dentro desta janela dão caveira vermelha. */
export const UNJUST_WINDOW_MS = 24 * 3600000;
export const UNJUST_KILLS_FOR_RED = 3;
const SKULL_RANK: Record<SkullKind, number> = { yellow: 1, white: 2, red: 3 };
/** Distância máxima para receber a parte da XP do grupo. */
export const PARTY_SHARE_RANGE = 20;

export function actorById(w: World, id: string | null | undefined): PlayerEntity | null {
  if (!id) return null;
  if (w.human.id === id) return w.human;
  return w.heroes.get(id) ?? null;
}

export function actorName(w: World, id: string): string {
  return actorById(w, id)?.character.name ?? id;
}

// ------------------------------------------------------------------ grupo
export function allParties(w: World): Party[] {
  return w.social.party ? [w.social.party, ...w.social.heroParties] : w.social.heroParties;
}

export function partyOf(w: World, id: string): Party | null {
  return allParties(w).find((p) => p.members.includes(id)) ?? null;
}

export function sameParty(w: World, a: string, b: string): boolean {
  const p = partyOf(w, a);
  return !!p && p.members.includes(b);
}

// ------------------------------------------------------------------ modo guerra
export function atWar(w: World): boolean {
  return w.social.war.mode !== 'off';
}

/** Guilda do personagem na guerra de guildas (null fora dela). */
export function guildOf(w: World, id: string): 0 | 1 | null {
  return w.social.war.mode === 'guilds' ? (w.social.war.guilds.get(id) ?? null) : null;
}

export function sameGuild(w: World, a: string, b: string): boolean {
  const g = guildOf(w, a);
  return g !== null && g === guildOf(w, b);
}

/** Aliado na guerra: mesmo grupo ou mesma guilda. */
export function isWarAlly(w: World, a: string, b: string): boolean {
  return a === b || sameParty(w, a, b) || sameGuild(w, a, b);
}

/** Inimigo na guerra: com a guerra ligada, todo personagem que não é aliado. */
export function isWarEnemy(w: World, a: string, b: string): boolean {
  return atWar(w) && !isWarAlly(w, a, b);
}

/** Peso de um personagem na divisão das guildas: o nível (o Knight conta um pouco mais, é quem segura a linha). */
const guildWeight = (a: PlayerEntity): number =>
  a.character.level + (a.character.vocation === 'knight' ? 2 : 0);

/**
 * Sorteia as duas guildas equilibrando o número de pessoas E os níveis: do mais forte para o mais fraco (com um
 * pouco de acaso entre níveis parecidos), cada um vai para a guilda com menos gente e, empatando, a com menos nível
 * somado — fica uma "serpentina" (1º A, 2º e 3º B, 4º e 5º A...), com fortes e fracos dos dois lados. O grupo do
 * jogador entra inteiro (é fixo); os grupos só de heróis se desfazem (a guilda vira o grupo).
 */
export function assignGuilds(w: World): void {
  const guilds = new Map<string, 0 | 1>();
  const actors = allActors(w);
  const humanParty = w.social.party?.guild === undefined ? w.social.party : null;
  const units: { ids: string[]; weight: number }[] = [];
  const seen = new Set<string>();
  if (humanParty) {
    const ids = humanParty.members.filter((id) => actors.some((a) => a.id === id));
    ids.forEach((id) => seen.add(id));
    units.push({
      ids,
      weight: ids.reduce((s, id) => s + guildWeight(actors.find((a) => a.id === id)!), 0),
    });
  }
  for (const a of actors)
    if (!seen.has(a.id)) units.push({ ids: [a.id], weight: guildWeight(a) + w.rng.next() * 2.5 });
  units.sort((a, b) => b.ids.length - a.ids.length || b.weight - a.weight);
  const cap = Math.ceil(actors.length / 2);
  const size = [0, 0];
  const lv = [0, 0];
  const first: 0 | 1 = w.rng.chance(0.5) ? 0 : 1;
  for (const u of units) {
    const fits = ([0, 1] as const).filter((g) => size[g]! + u.ids.length <= cap);
    const pool = fits.length ? fits : ([0, 1] as const);
    const g = [...pool].sort((x, y) => size[x]! - size[y]! || lv[x]! - lv[y]! || (x === first ? -1 : 1))[0]!;
    for (const id of u.ids) guilds.set(id, g);
    size[g]! += u.ids.length;
    lv[g]! += u.weight;
  }
  w.social.war.guilds = guilds;
}

/** Quem entra no mundo com a guerra de guildas em andamento vai para a guilda com menos gente (empate: menos nível). */
export function ensureGuild(w: World, id: string): void {
  if (w.social.war.mode !== 'guilds') return;
  if (!w.social.war.guilds.has(id)) {
    const online = allActors(w).filter((a) => a.id !== id);
    const of = (g: number) => online.filter((a) => w.social.war.guilds.get(a.id) === g);
    const n = [of(0).length, of(1).length];
    const l = [0, 1].map((g) => of(g).reduce((s, a) => s + guildWeight(a), 0));
    const g: 0 | 1 =
      n[0] !== n[1]
        ? n[0]! < n[1]!
          ? 0
          : 1
        : l[0] !== l[1]
          ? l[0]! < l[1]!
            ? 0
            : 1
          : w.rng.chance(0.5)
            ? 0
            : 1;
    w.social.war.guilds.set(id, g);
  }
  syncGuildParties(w);
}

/** Quem lidera o grupo de uma guilda só de heróis: o de maior nível (o Knight vale um pouco mais). */
function guildLeader(w: World, ids: string[]): string {
  return [...ids].sort((a, b) => guildWeight(actorById(w, b)!) - guildWeight(actorById(w, a)!))[0]!;
}

/**
 * Na guerra de guildas cada guilda é UM grupo fixo com todos os seus membros online (ninguém entra nem sai por
 * convite; quem desloga sai e quem chega entra sozinho). Formação livre: cada um segue a própria caça. Fora das
 * guildas, os grupos de guilda se desfazem.
 */
export function syncGuildParties(w: World): void {
  const war = w.social.war;
  if (war.mode !== 'guilds') {
    for (const p of allParties(w)) if (p.guild !== undefined) dropParty(w, p);
    return;
  }
  const online = allActors(w);
  for (const g of [0, 1] as const) {
    const ids = online.filter((a) => war.guilds.get(a.id) === g).map((a) => a.id);
    let p = allParties(w).find((x) => x.guild === g) ?? null;
    // ninguém da guilda fica em outro grupo
    for (const id of ids) {
      const o = partyOf(w, id);
      if (o && o !== p) leaveParty(w, id, true);
    }
    if (ids.length < 2) {
      if (p) dropParty(w, p);
      continue;
    }
    const humanIn = ids.includes(w.human.id);
    if (!p) {
      p = {
        leaderId: humanIn ? w.human.id : guildLeader(w, ids),
        members: [],
        formation: 'free',
        targeting: 'nearest',
        friendlyFire: false,
        trail: [],
        guild: g,
      };
      if (!humanIn) w.social.heroParties.push(p);
    }
    p.members = [
      ...p.members.filter((id) => ids.includes(id)),
      ...ids.filter((id) => !p!.members.includes(id)),
    ];
    if (!p.members.includes(p.leaderId)) p.leaderId = humanIn ? w.human.id : guildLeader(w, ids);
    // o grupo com o jogador é sempre o "grupo dele" (painel, mensagens); os outros ficam na lista dos heróis
    if (humanIn && w.social.party !== p) {
      w.social.heroParties = w.social.heroParties.filter((x) => x !== p);
      w.social.party = p;
    } else if (!humanIn && w.social.party === p) {
      w.social.party = null;
      w.social.heroParties.push(p);
    }
  }
  w.human.scope.events.emit('partyChanged', {});
}

/**
 * Liga/desliga a guerra (vale na hora). Ligar também liga o PK. As guildas são sorteadas de novo a cada vez que o
 * modo guildas é escolhido; sair dele desfaz os grupos das guildas.
 */
export function setWarMode(w: World, mode: WarMode): void {
  w.social.war.mode = mode;
  if (mode !== 'off') w.social.pvp = true;
  if (mode === 'guilds') {
    w.social.invites = [];
    // os grupos de guilda antigos saem antes do sorteio (o do jogador conta como grupo dele)
    for (const p of allParties(w)) if (p.guild !== undefined) dropParty(w, p);
    assignGuilds(w);
  } else w.social.war.guilds = new Map();
  syncGuildParties(w);
}

/** Remove o grupo do mundo (o do jogador ou um só de heróis). */
function dropParty(w: World, p: Party): void {
  if (w.social.party === p) w.social.party = null;
  else w.social.heroParties = w.social.heroParties.filter((x) => x !== p);
}

/** Cria o grupo de dois: com o jogador humano vira o grupo dele; entre heróis, um grupo próprio. */
function createParty(w: World, leaderId: string, memberId: string): Party {
  const p: Party = {
    leaderId,
    members: [leaderId, memberId],
    formation: 'follow',
    // padrão: o alvo do líder, mas revida em quem bate nele (o "só o alvo do líder" deixa apanhar parado)
    targeting: 'leaderDefend',
    supply: 'restock',
    attackMode: 'economic',
    friendlyFire: false,
    trail: [],
  };
  // o jogador liderando: o grupo nasce com as regras que ele escolheu da última vez (salvas no personagem)
  if (leaderId === w.human.id) applyPartyPrefs(p, w.human.character.settings?.party);
  if (leaderId === w.human.id || memberId === w.human.id) w.social.party = p;
  else w.social.heroParties.push(p);
  return p;
}

function applyPartyPrefs(p: Party, prefs: Record<string, string | number | boolean> | undefined): void {
  if (!prefs) return;
  // (a antiga formação "fila" virou "seguir")
  if (prefs.formation === 'line') p.formation = 'follow';
  if (prefs.formation === 'free' || prefs.formation === 'follow' || prefs.formation === 'hold') p.formation = prefs.formation;
  if (prefs.targeting === 'leader' || prefs.targeting === 'leaderDefend' || prefs.targeting === 'nearest' || prefs.targeting === 'lure')
    p.targeting = prefs.targeting;
  if (prefs.supply === 'suicide' || prefs.supply === 'restock') p.supply = prefs.supply;
  if (prefs.attackMode === 'economic' || prefs.attackMode === 'extreme') p.attackMode = prefs.attackMode;
  if (typeof prefs.friendlyFire === 'boolean') p.friendlyFire = prefs.friendlyFire;
  if (prefs.sparMode === 'training' || prefs.sparMode === 'duel') p.sparMode = prefs.sparMode;
}

function notify(w: World, text: string, party?: Party | null): void {
  // mensagens de grupo vão para o registro do jogador humano; grupos só de heróis não o incomodam
  if (party && party !== w.social.party) return;
  w.human.scope.events.emit('message', { text, kind: 'system' });
  w.human.scope.events.emit('partyChanged', {});
}

export type PartyFail =
  'self' | 'notLeader' | 'alreadyInParty' | 'dead' | 'noInvite' | 'notMember' | 'guild' | 'locked';
export const PARTY_FAIL_MESSAGE: Record<PartyFail, string> = {
  self: 'Você não pode se convidar.',
  notLeader: 'Só o líder do grupo pode fazer isso.',
  alreadyInParty: 'Esse personagem já está em um grupo.',
  dead: 'Personagem indisponível.',
  noInvite: 'Convite expirado.',
  notMember: 'Esse personagem não está no grupo.',
  guild: 'Na guerra de guildas só dá para agrupar com a própria guilda.',
  locked: 'Na guerra de guildas o grupo é a guilda inteira: ninguém entra nem sai.',
};

export function invite(w: World, fromId: string, toId: string): PartyFail | null {
  if (fromId === toId) return 'self';
  const from = actorById(w, fromId);
  const to = actorById(w, toId);
  if (!from || !to || from.dead || to.dead) return 'dead';
  const party = partyOf(w, fromId);
  // o jogador humano convida mesmo sem ser o líder (os demais membros são heróis que seguem o que ele decide)
  if (party && party.members.includes(fromId) && party.leaderId !== fromId && fromId !== w.human.id)
    return 'notLeader';
  if (party && party.members.includes(toId)) return 'alreadyInParty';
  // guerra de guildas: os grupos são as guildas (fixos)
  if (w.social.war.mode === 'guilds') return 'locked';
  w.social.invites = w.social.invites.filter(
    (i) => !(i.fromId === fromId && i.toId === toId) && i.expiresAt > w.now,
  );
  w.social.invites.push({ fromId, toId, expiresAt: w.now + INVITE_MS });
  // só convites que envolvem o jogador aparecem na interface
  if (fromId === w.human.id || toId === w.human.id)
    w.human.scope.events.emit('partyInvite', {
      fromId,
      toId,
      fromName: from.character.name,
      toName: to.character.name,
    });
  if (fromId === w.human.id) message(w, `Convite enviado para ${to.character.name}.`, 'system');
  return null;
}

export function pendingInviteFor(w: World, toId: string): PartyInvite | null {
  return w.social.invites.find((i) => i.toId === toId && i.expiresAt > w.now) ?? null;
}

export function acceptInvite(w: World, toId: string, fromId?: string): PartyFail | null {
  const inv = w.social.invites.find(
    (i) => i.toId === toId && (!fromId || i.fromId === fromId) && i.expiresAt > w.now,
  );
  if (!inv) return 'noInvite';
  if (w.social.war.mode === 'guilds') return 'locked';
  w.social.invites = w.social.invites.filter((i) => i !== inv && i.toId !== toId);
  const into = partyOf(w, inv.fromId);
  if (into?.members.includes(toId)) return null;
  // convite do jogador humano vale mais: o herói sai de qualquer outro grupo e fica com o líder do servidor;
  // entre heróis, quem já está num grupo não troca por convite
  const current = partyOf(w, toId);
  if (current) {
    if (inv.fromId !== w.human.id) return 'alreadyInParty';
    leaveParty(w, toId);
  }
  // o convidante pode ter ficado sem grupo ao sair do dele (ex.: o herói era o único outro membro)
  const target = partyOf(w, inv.fromId);
  const party = target ?? createParty(w, inv.fromId, toId);
  if (target && !party.members.includes(toId)) party.members.push(toId);
  notify(w, `${actorName(w, toId)} entrou no grupo de ${actorName(w, party.leaderId)}.`, party);
  return null;
}

export function declineInvite(w: World, toId: string): void {
  const inv = pendingInviteFor(w, toId);
  if (!inv) return;
  w.social.invites = w.social.invites.filter((i) => i !== inv);
  if (inv.fromId === w.human.id || toId === w.human.id)
    notify(w, `${actorName(w, toId)} recusou o convite de grupo.`);
}

/** Sai do grupo. O grupo da guilda é fixo: só sai à força (quem desloga, a reorganização das guildas). */
export function leaveParty(w: World, id: string, force = false): PartyFail | null {
  const p = partyOf(w, id);
  if (!p) return 'notMember';
  if (p.guild !== undefined && !force) return 'locked';
  p.members = p.members.filter((m) => m !== id);
  const name = actorName(w, id);
  if (p.members.length < 2) {
    dropParty(w, p);
    notify(w, `${name} saiu. O grupo foi desfeito.`, p);
    return null;
  }
  if (p.leaderId === id) p.leaderId = p.members[0]!;
  notify(w, `${name} saiu do grupo.`, p);
  return null;
}

export function kickFromParty(w: World, leaderId: string, id: string): PartyFail | null {
  const p = partyOf(w, leaderId);
  if (!p) return 'notMember';
  if (p.leaderId !== leaderId) return 'notLeader';
  if (!p.members.includes(id)) return 'notMember';
  if (p.guild !== undefined) return 'locked';
  return leaveParty(w, id);
}

export function passLeadership(w: World, leaderId: string, toId: string): PartyFail | null {
  const p = partyOf(w, leaderId);
  if (!p) return 'notMember';
  if (p.leaderId !== leaderId) return 'notLeader';
  if (!p.members.includes(toId)) return 'notMember';
  p.leaderId = toId;
  p.trail = []; // o rastro da fila passa a ser o do novo líder
  notify(
    w,
    toId === w.human.id
      ? 'Você agora é o líder do grupo.'
      : `${actorName(w, toId)} agora é o líder do grupo.`,
  );
  return null;
}

/** Quem recebe parte da XP de um monstro abatido por `killerId` (o próprio, ou o grupo próximo e vivo). */
/**
 * Quem leva os itens da próxima criatura do grupo: o próximo membro do rodízio que esteja entre os que receberam a XP
 * (vivo e perto). Sem grupo, ninguém (o saco é de quem pegar).
 */
export function nextLootReceiver(w: World, killerId: string, receivers: readonly PlayerEntity[]): string | null {
  const p = partyOf(w, killerId);
  if (!p || receivers.length <= 1) return null;
  const n = p.members.length;
  const start = p.lootTurn ?? 0;
  for (let k = 0; k < n; k++) {
    const id = p.members[(start + k) % n]!;
    if (receivers.some((r) => r.id === id)) {
      p.lootTurn = (start + k + 1) % n;
      return id;
    }
  }
  return null;
}

export function xpReceivers(w: World, killerId: string, at: { x: number; y: number }): PlayerEntity[] {
  const killer = actorById(w, killerId);
  if (!killer) return [];
  const p = partyOf(w, killerId);
  if (!p) return [killer];
  return p.members
    .map((id) => actorById(w, id))
    .filter(
      (a): a is PlayerEntity => !!a && !a.dead && (a === killer || chebyshev(a, at) <= PARTY_SHARE_RANGE),
    );
}

// ------------------------------------------------------------------ PK
export type PvpFail = 'off' | 'self' | 'party' | 'guild' | 'pz' | 'dead';
export const PVP_FAIL_MESSAGE: Record<PvpFail, string> = {
  off: 'Ataque a jogadores desligado (ative o PK).',
  self: 'Você não pode atacar a si mesmo.',
  party: 'Membros do grupo só se atacam com o treino liberado.',
  guild: 'Membros da mesma guilda não se atacam.',
  pz: 'Ninguém pode lutar dentro de uma área protegida.',
  dead: 'Alvo indisponível.',
};

export function canAttackActor(w: World, attacker: PlayerEntity, victim: PlayerEntity): PvpFail | null {
  if (attacker.id === victim.id) return 'self';
  if (victim.dead || attacker.dead) return 'dead';
  const party = sameParty(w, attacker.id, victim.id);
  // membros só se atacam com o "ataque entre membros" ligado (treino); fora do grupo, só com PK
  if (party && !partyOf(w, attacker.id)!.friendlyFire) return 'party';
  if (!party && !w.social.pvp && !atWar(w)) return 'off';
  if (!party && sameGuild(w, attacker.id, victim.id)) return 'guild';
  if (isPz(w.map, attacker.x, attacker.y) || isPz(w.map, victim.x, victim.y)) return 'pz';
  return null;
}

/** Ataque entre membros do grupo liberado (treino ou duelo): sem caveira e sem perda de ouro. */
export function isSparring(w: World, a: string, b: string): boolean {
  return sameParty(w, a, b) && !!partyOf(w, a)?.friendlyFire;
}

/** Modo do ataque entre dois membros: 'training' (nunca passam de 50% da vida um do outro), 'duel' (até morrer) ou null. */
export function sparMode(w: World, a: string, b: string): 'training' | 'duel' | null {
  if (!isSparring(w, a, b)) return null;
  return partyOf(w, a)?.sparMode === 'duel' ? 'duel' : 'training';
}

/**
 * Quem faz o papel de tanque no modo "lurar": o Knight do grupo (o de maior nível) e, sem Knight, o Paladin.
 * Pode ser o jogador: então os heróis só ajudam a atacar o que vier.
 */
/**
 * Quem lura: o Knight (o de maior nível; o líder só se não houver outro) ou, sem Knight, o membro mais forte que não é
 * o líder. Nunca o jogador humano (quem lura é a IA).
 */
export function lureTankId(w: World, party: Party): string | null {
  const alive = party.members
    .map((id) => actorById(w, id))
    .filter((a): a is PlayerEntity => !!a && !a.dead && a.id !== w.human.id);
  const strength = (a: PlayerEntity) => a.character.level * 10 + a.stats.maxHealth * 0.05 + a.stats.armor;
  const knights = alive
    .filter((a) => a.character.vocation === 'knight')
    .sort((a, b) => Number(a.id === party.leaderId) - Number(b.id === party.leaderId) || b.character.level - a.character.level);
  if (knights[0]) return knights[0].id;
  return alive.filter((a) => a.id !== party.leaderId).sort((a, b) => strength(b) - strength(a))[0]?.id ?? null;
}

/** Em treino o ataque para quando a vida do alvo chega a 50% (ele se cura e, acima disso, volta a apanhar). */
export const TRAINING_HP_FLOOR = 0.5;

export type PartySetting = {
  formation?: PartyFormation;
  targeting?: PartyTargeting;
  supply?: PartySupply;
  attackMode?: PartyAttackMode;
  friendlyFire?: boolean;
  sparMode?: 'training' | 'duel';
};
export const TARGETING_LABEL: Record<PartyTargeting, string> = {
  leader: 'só o alvo do líder',
  leaderDefend: 'alvo do líder e autodefesa',
  nearest: 'cada um o mais próximo',
  lure: 'lurar (o grupo parado e o Knight puxa as criaturas)',
};
/** Só o líder muda as regras do grupo. */
export function configureParty(w: World, leaderId: string, patch: PartySetting): PartyFail | null {
  const p = partyOf(w, leaderId);
  if (!p) return 'notMember';
  if (p.leaderId !== leaderId) return 'notLeader';
  Object.assign(p, patch);
  const txt =
    patch.formation !== undefined
      ? `Formação: ${patch.formation === 'free' ? 'livre' : patch.formation === 'follow' ? 'todos seguem o líder' : 'segurar posição (todos parados)'}.`
      : patch.targeting !== undefined
        ? `Dinâmica de caça: ${TARGETING_LABEL[patch.targeting]}.`
        : patch.supply !== undefined
          ? `Ordem aos heróis: ${patch.supply === 'suicide' ? 'suicida (ficam no grupo mesmo sem poção)' : 'recarregar quando precisar (vão à vila e voltam)'}.`
          : patch.attackMode !== undefined
            ? `Modo de ataque: ${patch.attackMode === 'extreme' ? 'extremo (matar rápido, gastando mana)' : 'econômico (a magia mais eficiente)'}.`
            : patch.friendlyFire === false
          ? 'Ataque entre membros: bloqueado.'
          : `Ataque entre membros: ${patch.sparMode === 'duel' ? 'duelo (até morrer)' : 'treino (param com 50% de vida)'}.`;
  notify(w, txt);
  return null;
}

/** Desfaz o grupo (só o líder). */
export function disbandParty(w: World, leaderId: string): PartyFail | null {
  const p = partyOf(w, leaderId);
  if (!p) return 'notMember';
  if (p.leaderId !== leaderId) return 'notLeader';
  if (p.guild !== undefined) return 'locked';
  dropParty(w, p);
  notify(w, 'O grupo foi desfeito.', p);
  return null;
}

/** Registra o rastro do líder (os seguidores andam pelos passos dele). */
export function recordLeaderTrail(w: World): void {
  for (const p of allParties(w)) {
    const leader = actorById(w, p.leaderId);
    if (!leader) continue;
    const last = p.trail[0];
    if (!last || last.x !== leader.x || last.y !== leader.y) {
      p.trail.unshift({ x: leader.x, y: leader.y });
      if (p.trail.length > 24) p.trail.length = 24;
    }
  }
}

/** Posição desejada de um membro conforme a formação (null = livre). */
export function formationSpot(
  w: World,
  memberId: string,
): { x: number; y: number; tolerance: number } | null {
  const p = partyOf(w, memberId);
  // livre e segurar posição: ninguém anda atrás do líder
  if (!p || p.formation !== 'follow' || p.leaderId === memberId) return null;
  const leader = actorById(w, p.leaderId);
  if (!leader || leader.dead) return null;
  return { x: leader.x, y: leader.y, tolerance: 2 }; // perto do líder, com 1 tile vazio entre os dois
}

/** Caveira ativa do personagem (ou null). */
export function skullOf(w: World, id: string): SkullState | null {
  const s = w.social.skulls.get(id);
  return s && s.until > pkNow(w) ? s : null;
}

export function hasSkull(w: World, id: string): boolean {
  return !!skullOf(w, id);
}

/** Coloca uma caveira: a de maior gravidade vence (vermelha > branca > amarela). Branca/amarela duram o PZ lock. */
function setSkull(w: World, id: string, kind: SkullKind, ms = 0): void {
  const cur = skullOf(w, id);
  if (kind === 'red') {
    if (!cur || cur.kind !== 'red') w.social.skulls.set(id, { kind, until: pkNow(w) + ms });
    else cur.until = Math.max(cur.until, pkNow(w) + ms);
    return;
  }
  if (cur && SKULL_RANK[kind] <= SKULL_RANK[cur.kind]) return;
  w.social.skulls.set(id, { kind, until: Math.max(w.social.pzLocks.get(id) ?? 0, pkNow(w)) });
}

/** PZ lock: quanto falta (ms) e se ainda está ativo. */
export function pzLockMs(w: World, id: string): number {
  return Math.max(0, (w.social.pzLocks.get(id) ?? 0) - pkNow(w));
}
export function isPzLocked(w: World, id: string): boolean {
  return pzLockMs(w, id) > 0;
}

/** Caveiras branca/amarela só somem quando o PZ lock some: o fim delas acompanha o do PZ lock. */
function syncSkull(w: World, id: string): void {
  const s = w.social.skulls.get(id);
  if (s && s.kind !== 'red') s.until = Math.max(w.social.pzLocks.get(id) ?? 0, pkNow(w));
}

function lockPz(w: World, id: string, ms: number): void {
  w.social.pzLocks.set(id, Math.max(w.social.pzLocks.get(id) ?? 0, pkNow(w) + ms));
  syncSkull(w, id);
}

/**
 * Qualquer combate (atacar ou ser atacado, por personagem, NPC ou criatura) renova o PZ lock (e a caveira
 * branca/amarela que o acompanha) para 30 s se faltarem menos que isso: é preciso ficar 30 s inteiros sem
 * lutar para eles acabarem. A caveira vermelha não renova.
 */
export function touchCombat(w: World, id: string): void {
  const lock = w.social.pzLocks.get(id);
  if (lock && lock > pkNow(w) && lock - pkNow(w) < SKULL_RENEW_MS) {
    w.social.pzLocks.set(id, pkNow(w) + SKULL_RENEW_MS);
    syncSkull(w, id);
  }
}

/** Registra o dano que a vítima recebeu (de personagens e de criaturas; golpe bloqueado conta como participação). */
export function recordDamage(w: World, victimId: string, sourceId: string, amount: number): void {
  if (amount < 0) return;
  const list = (w.social.damageLog.get(victimId) ?? []).filter((d) => pkNow(w) - d.at < KILL_CREDIT_MS);
  list.push({ id: sourceId, amount, at: pkNow(w) });
  w.social.damageLog.set(victimId, list);
}

/**
 * Quem matou a vítima, para a regra de PK (como no Tibia): TODO personagem que a feriu nos últimos 60 s — em grupo,
 * cada um que bateu leva a morte, não só quem deu o golpe final ou o maior dano. Só personagens contam: o dano das
 * criaturas é ignorado, então quem mata alguém junto com monstros (ou deixa o monstro dar o golpe final) leva a morte
 * do mesmo jeito. Ordem: do maior dano para o menor.
 */
export function killCredits(w: World, victimId: string): string[] {
  const sums = new Map<string, number>();
  for (const d of w.social.damageLog.get(victimId) ?? []) {
    if (d.id === victimId || pkNow(w) - d.at >= KILL_CREDIT_MS || !actorById(w, d.id)) continue;
    sums.set(d.id, (sums.get(d.id) ?? 0) + d.amount);
  }
  return [...sums].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

/** Por quanto tempo quem foi morto injustamente pode se vingar do assassino (caveira amarela só para ele). */
export const REVENGE_MS = 15 * 60000;

/** `avenger` pode se vingar de `killerId` (foi morto injustamente por ele há pouco)? */
export function hasRevenge(w: World, avengerId: string, killerId: string): boolean {
  return (w.social.revenge.get(`${avengerId}>${killerId}`) ?? -Infinity) > pkNow(w);
}

/**
 * Caveira de `id` como `viewerId` a vê: a caveira real ou, se o viewer foi morto injustamente por ele há pouco e ele
 * não tem caveira pior, a amarela da vingança (só o viewer a enxerga).
 */
export function skullSeenBy(w: World, viewerId: string, id: string): SkullKind | null {
  const s = skullOf(w, id)?.kind ?? null;
  if (s === 'red' || s === 'white') return s;
  return hasRevenge(w, viewerId, id) ? 'yellow' : s;
}

/** Aviso na tela (e no registro) para o jogador humano sobre PK. */
function pkNotice(w: World, id: string, text: string, danger: boolean): void {
  if (id !== w.human.id) return;
  message(w, text, 'warning');
  w.human.scope.events.emit('pkNotice', { text, danger });
}

/**
 * Registra um ataque entre personagens e aplica as marcas conforme a caveira da vítima:
 * - vítima sem caveira: o atacante vira agressor (caveira branca) — e quem revida contra ele não ganha caveira;
 * - vítima com caveira branca: um terceiro que a ataca sem ter sido atacado por ela fica com caveira amarela;
 * - vítima com caveira vermelha: justo, nada muda.
 * Todo atacante recebe PZ lock de 2 min.
 */
export function registerAggression(w: World, attackerId: string, victimId: string): void {
  const defending = attackedRecently(w, victimId, attackerId, PZ_LOCK_ATTACK_MS); // a vítima atacou o atacante antes
  w.social.aggressions.set(`${attackerId}>${victimId}`, pkNow(w));
  if (isSparring(w, attackerId, victimId)) return; // treino no grupo não dá caveira nem PZ lock
  armPk(w, attackerId); // atacando: o modo PK segue ligado
  lockPz(w, attackerId, PZ_LOCK_ATTACK_MS);
  if (w.social.enforced) {
    // PvP Enforced: ninguém ganha caveira; o combate só renova o PZ lock
    touchCombat(w, attackerId);
    touchCombat(w, victimId);
    return;
  }
  const victim = skullOf(w, victimId)?.kind ?? null;
  if (hasRevenge(w, attackerId, victimId)) {
    // vingança contra quem o matou injustamente: só o PZ lock, sem caveira
  } else if (victim === 'red') {
    // atacar um caveira vermelha é justo: nada muda
  } else if (victim === 'white') {
    // revidar contra quem te atacou é defesa; já um terceiro que bate numa caveira branca fica amarelo
    if (!defending && !skullOf(w, attackerId)) {
      setSkull(w, attackerId, 'yellow');
      pkNotice(
        w,
        attackerId,
        'Você atacou uma caveira branca sem ser atacado por ela: caveira AMARELA.',
        false,
      );
    }
  } else if (!defending) {
    // vítima sem caveira: o atacante vira agressor
    const had = skullOf(w, attackerId);
    setSkull(w, attackerId, 'white');
    if (!had || had.kind === 'yellow')
      pkNotice(w, attackerId, 'Ataque injusto: você ficou com caveira BRANCA.', false);
  }
  touchCombat(w, attackerId);
  touchCombat(w, victimId);
}

/**
 * Matou outro personagem: PZ lock de 5 min (a caveira branca/amarela acompanha). Se a vítima não tinha caveira a
 * morte é injusta (aviso na tela); a 3ª em 24 h dá caveira vermelha por 24 h. Matar uma caveira
 * branca/amarela/vermelha é justo.
 */
export function registerPlayerKill(
  w: World,
  killerId: string,
  victimSkull: SkullKind | null,
  victimName = 'o personagem',
  victimId?: string,
): void {
  if (killerId === victimId) return;
  lockPz(w, killerId, PZ_LOCK_KILL_MS);
  if (w.social.enforced) return; // PvP Enforced: matar não dá caveira nem conta morte injusta
  // a vingança (a vítima tinha matado o killer injustamente há pouco) é justa: só o PZ lock
  if (victimId && hasRevenge(w, killerId, victimId)) {
    w.social.revenge.delete(`${killerId}>${victimId}`);
    pkNotice(w, killerId, `Vingança cumprida contra ${victimName}: sem caveira, só o PZ lock.`, false);
    return;
  }
  if (victimSkull !== null) return;
  // a vítima vê o assassino com caveira amarela e pode se vingar sem caveira nem morte injusta
  if (victimId) {
    w.social.revenge.set(`${victimId}>${killerId}`, pkNow(w) + REVENGE_MS);
    pkNotice(
      w,
      victimId,
      `${actorName(w, killerId)} te matou injustamente: para você ele está com caveira AMARELA por 15 min — pode atacá-lo e matá-lo sem caveira nem morte injusta (só o PZ lock).`,
      false,
    );
  }
  setSkull(w, killerId, 'white');
  syncSkull(w, killerId);
  const list = (w.social.unjust.get(killerId) ?? []).filter((t) => pkNow(w) - t < UNJUST_WINDOW_MS);
  list.push(pkNow(w));
  w.social.unjust.set(killerId, list);
  if (list.length >= UNJUST_KILLS_FOR_RED) {
    setSkull(w, killerId, 'red', RED_SKULL_MS);
    pkNotice(
      w,
      killerId,
      `MORTE INJUSTA! (${list.length}/${UNJUST_KILLS_FOR_RED}) Você ficou com caveira VERMELHA por 24 horas!`,
      true,
    );
  } else
    pkNotice(
      w,
      killerId,
      `MORTE INJUSTA! Você matou ${victimName}, que não tinha caveira (${list.length}/${UNJUST_KILLS_FOR_RED} em 24 h; a 3ª dá caveira vermelha).`,
      true,
    );
}

/**
 * Morreu: perde o PZ lock; a caveira vermelha continua contando, as demais somem (renasce sem caveira). O que ele fez
 * na vida anterior também acaba: o dano que causou em outros personagens não conta mais como participação numa morte
 * (antes, se alguém em quem ele bateu morresse depois, ele ganhava PZ lock de 5 min e caveira já no templo) e os
 * ataques dele deixam de valer como agressão recente.
 */
export function onPlayerDeath(w: World, id: string): void {
  w.social.pzLocks.delete(id);
  w.social.damageLog.delete(id);
  if (skullOf(w, id)?.kind !== 'red') w.social.skulls.delete(id);
  for (const [victim, list] of w.social.damageLog) {
    const kept = list.filter((d) => d.id !== id);
    if (kept.length !== list.length) w.social.damageLog.set(victim, kept);
  }
  for (const key of [...w.social.aggressions.keys()]) if (key.startsWith(`${id}>`)) w.social.aggressions.delete(key);
}

// ------------------------------------------------------------------ persistência (tempo real, vale entre sessões)
/** Copia o estado de PK salvo no personagem (tempo real) para o mundo (tempo de simulação). */
export function loadPk(w: World, a: PlayerEntity): void {
  const pk = a.character.pk;
  if (!pk) return;
  const real = Date.now();
  if (pk.skull && pk.skullUntil > real)
    w.social.skulls.set(a.id, { kind: pk.skull, until: pkNow(w) + (pk.skullUntil - real) });
  if (pk.pzLockUntil > real) w.social.pzLocks.set(a.id, pkNow(w) + (pk.pzLockUntil - real));
  w.social.unjust.set(
    a.id,
    pk.unjust.filter((t) => real - t < UNJUST_WINDOW_MS).map((t) => pkNow(w) - (real - t)),
  );
}

/** Grava o estado de PK do mundo no personagem (para salvar). */
export function savePk(w: World, a: PlayerEntity): void {
  const real = Date.now();
  const s = skullOf(w, a.id);
  a.character.pk = {
    skull: s?.kind ?? null,
    skullUntil: s ? real + (s.until - pkNow(w)) : 0,
    pzLockUntil: isPzLocked(w, a.id) ? real + pzLockMs(w, a.id) : 0,
    unjust: (w.social.unjust.get(a.id) ?? [])
      .filter((t) => pkNow(w) - t < UNJUST_WINDOW_MS)
      .map((t) => real - (pkNow(w) - t)),
  };
}

/** `a` atacou `b` nos últimos `ms`? */
/** O modo PK fica ligado por este tempo depois do último ataque a um personagem. */
export const PK_ARM_MS = 60000;

/** Liga (ou renova) o modo PK do personagem: ele decidiu atacar alguém. */
export function armPk(w: World, id: string): void {
  (w.social.pkArmed ??= new Map()).set(id, pkNow(w) + PK_ARM_MS);
}

/** O modo PK do personagem está ligado? */
export function isPkArmed(w: World, id: string): boolean {
  return (w.social.pkArmed?.get(id) ?? -Infinity) > pkNow(w);
}

/**
 * Pode acertar este personagem SEM ter mirado nele (magia de área)? Só com o modo PK ligado, contra quem o atacou
 * (legítima defesa) ou no treino entre membros do grupo.
 */
export function pkIntends(w: World, attacker: string, victim: string): boolean {
  return isPkArmed(w, attacker) || attackedRecently(w, victim, attacker, PK_ARM_MS) || isSparring(w, attacker, victim);
}

export function attackedRecently(w: World, a: string, b: string, ms = 30000): boolean {
  return pkNow(w) - (w.social.aggressions.get(`${a}>${b}`) ?? -Infinity) < ms;
}

/** Limpa convites vencidos e a caveira expirada. */
export function updateSocial(w: World): void {
  recordLeaderTrail(w);
  if (w.social.invites.some((i) => i.expiresAt <= w.now))
    w.social.invites = w.social.invites.filter((i) => i.expiresAt > w.now);
  for (const [id, sk] of w.social.skulls) if (sk.until <= pkNow(w)) w.social.skulls.delete(id);
  for (const [id, until] of w.social.pzLocks) if (until <= pkNow(w)) w.social.pzLocks.delete(id);
  if (w.social.pkArmed) for (const [id, until] of w.social.pkArmed) if (until <= pkNow(w)) w.social.pkArmed.delete(id);
  for (const [k, until] of w.social.revenge) if (until <= pkNow(w)) w.social.revenge.delete(k);
  // guerra de guildas: quem entrou ou saiu do mundo entra/sai do grupo da guilda
  if (w.social.war.mode === 'guilds' && w.now >= (w.social.war.nextSyncAt ?? 0)) {
    w.social.war.nextSyncAt = w.now + 2000;
    syncGuildParties(w);
  }
  // membros que deixaram de existir saem do grupo
  for (const p of [...allParties(w)]) {
    if (!p.members.some((id) => !allActors(w).some((a) => a.id === id))) continue;
    p.members = p.members.filter((id) => allActors(w).some((a) => a.id === id));
    if (p.members.length < 2) dropParty(w, p);
    else if (!p.members.includes(p.leaderId)) p.leaderId = p.members[0]!;
  }
}
