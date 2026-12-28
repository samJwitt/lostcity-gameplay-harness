import type { ClientParts, GameClient, InterfaceType } from '../src/index.ts';

const SIZE = 104;
export const BASE = { x: 3040, z: 3072 };
const OPEN = -1;

export const com = (id: number, change: Partial<InterfaceType> = {}): InterfaceType => ({
  id,
  clientCode: 0,
  type: 4,
  buttonType: 0,
  hide: false,
  children: null,
  ...{ x: 0, y: 0, width: 0, height: 0, childX: null, childY: null },
  ...{ scrollPos: 0, scrollHeight: 0, marginX: 0, marginY: 0 },
  ...{ invBackgroundX: null, invBackgroundY: null, objSwap: false },
  linkObjType: null,
  linkObjNumber: null,
  objOps: false,
  objUse: false,
  iop: null,
  text: null,
  text2: null,
  colour: 0,
  buttonText: null,
  targetVerb: null,
  targetBase: null,
  targetMask: 0,
  scripts: null,
  scriptOperand: null,
  model1Type: 0,
  model1Id: 0,
  ...change,
});

/** A layer holding the given children. */
export const layer = (id: number, ...children: number[]) => com(id, { type: 0, children });

export const entity = (x: number, z: number, change: object = {}) => ({
  routeX: [x],
  routeZ: [z],
  routeLength: 0,
  primaryAnim: -1,
  faceEntity: -1,
  health: 0,
  totalHealth: 0,
  combatCycle: -1000,
  ...change,
});

/** A small world: an open field with whatever a test puts in it. */
export function fakeClient(change: Partial<GameClient> = {}) {
  const flags = new Int32Array(SIZE * SIZE);
  const walls = new Map<string, number>();
  const calls: number[][] = [];
  const beside = (x: number, z: number, dx: number, dz: number) =>
    Math.abs(x - dx) + Math.abs(z - dz) <= 1;
  const client: GameClient = {
    ingame: false,
    sceneState: 0,
    loginUser: '',
    loginPass: '',
    loginMes1: '',
    loginMes2: '',
    idleTimer: 0,
    orbitCameraPitch: 128,
    timeoutTimer: 0,
    midiActive: true,
    waveEnabled: true,
    errorStarted: false,
    errorLoading: false,
    errorHost: false,
    errorMessage: null,
    onDemand: { message: '' },
    localPlayer: { ...entity(50, 50), name: 'Bot', combatLevel: 3 },
    selfSlot: 9,
    mapBuildBaseX: BASE.x,
    mapBuildBaseZ: BASE.z,
    minusedlevel: 0,
    ...{ camX: 0, camY: 0, camZ: 0, camPitch: 0, camYaw: 0 },
    getAvH: () => 0,
    npc: [],
    npcCount: 0,
    npcIds: [],
    players: [],
    playerCount: 0,
    playerIds: [],
    world: {
      wallType: (_, x, z) => walls.get(`${x},${z}`) ?? 0,
      sceneType: () => 0,
      gdType: () => 0,
      decorType: () => 0,
      typeCode2: () => 10,
    },
    collision: [
      {
        flags,
        testWall: () => false,
        testWDecor: () => false,
        testLoc: beside,
      },
    ],
    groundObj: [Array.from({ length: SIZE }, () => new Array<null>(SIZE).fill(null))],
    statXP: [0, 1154],
    statBaseLevel: [1, 10],
    statEffectiveLevel: [1, 7],
    runenergy: 100,
    runweight: 0,
    var: [],
    mainModalId: OPEN,
    chatModalId: OPEN,
    sideModalId: OPEN,
    sideIcon: new Array<number>(14).fill(-1),
    activeIcon: 3,
    tutComId: -1,
    tutComMessage: null,
    tutFlashIcon: -1,
    hintType: 0,
    hintNpc: 0,
    hintTileX: 0,
    hintTileZ: 0,
    chatType: new Array<number>(100).fill(0),
    chatText: new Array<string | null>(100).fill(null),
    dialogInputOpen: false,
    resumedPauseButton: false,
    redrawChat: false,
    redrawSide: false,
    redrawIcons: false,
    keyQueue: [],
    keyQueueWritePos: 0,
    ...{ mouseX: -1, mouseY: -1, mouseButton: 0 },
    ...{ objDragArea: 0, objDragComId: 0, objDragSlot: 0, objDragCycle: 0 },
    ...{ objGrabX: 0, objGrabY: 0, objGrabThreshold: false },
    menuAction: [],
    menuParamA: [],
    menuParamB: [],
    menuParamC: [],
    login: async () => {
      client.ingame = true;
    },
    doAction: () => {
      calls.push([
        client.menuAction[0]!,
        client.menuParamA[0]!,
        client.menuParamB[0]!,
        client.menuParamC[0]!,
      ]);
    },
    tryMove: (...args) => {
      calls.push([args[2], args[3]]);
      return true;
    },
    getIfActive: () => false,
    getIfVar: () => 42,
    ...change,
  };
  const list: (InterfaceType | null)[] = [];
  const Client = { loopCycle: 1, drawCycle: 1, readbit: [1, 3, 7] };
  const parts = {
    client,
    Client,
    IfType: { list },
    LocType: {
      list: (id: number) => ({
        name: id === 7 ? 'Door' : 'Tree',
        op: [id === 7 ? 'Open' : 'Chop down', null, null, null, null],
        active: true,
        width: 1,
        length: 1,
        forceapproach: 0,
        multiloc: null,
        multivarbit: -1,
      }),
    },
    ObjType: {
      list: (id: number) => ({
        id,
        name: ['Logs', 'Tinderbox', 'Bronze dagger', 'Logs'][id] ?? `Item ${id}`,
        op: null,
        iop: id === 2 ? [null, 'Wield', null, null, null] : null,
        certtemplate: id === 3 ? 799 : -1,
      }),
    },
    VarBitType: { list: [] },
    skillNames: ['attack', 'defence'],
    skillUsed: [true, true],
    canvas: { focus() {}, blur() {}, toDataURL: () => 'data:image/webp;base64,AA==' },
  } as unknown as ClientParts;

  return {
    client,
    Client,
    parts,
    calls,
    flags,
    /** Put scenery on a local tile. Returns its typecode. */
    scenery(x: number, z: number, id: number): number {
      const typecode = (2 << 29) | (id << 14) | (z << 7) | x;
      walls.set(`${x},${z}`, typecode);
      return typecode;
    },
    remove: (x: number, z: number) => walls.delete(`${x},${z}`),
    show(...coms: InterfaceType[]) {
      for (const c of coms) list[c.id] = c;
    },
    say(type: number, text: string) {
      client.chatText = [text, ...Array.from(client.chatText)].slice(0, 100);
      client.chatType = [type, ...Array.from(client.chatType)].slice(0, 100);
    },
  };
}
