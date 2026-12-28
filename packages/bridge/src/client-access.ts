/**
 * The only place that names the client's private fields.
 *
 * TypeScript's `private` does not exist at run time, and the harness build keeps property
 * names. A client update can still rename a field, so `missingFields` checks them all.
 */
type Numbers = ArrayLike<number>;
type Strings = ArrayLike<string | null>;
type WritableNumbers = Record<number, number>;

export interface ClientEntity {
  /** Local tile; index 0 is where the server says it is. */
  routeX: Numbers;
  routeZ: Numbers;
  routeLength: number;
  primaryAnim: number;
  /** An NPC index, a player slot plus 32768, or -1. */
  faceEntity: number;
  health: number;
  totalHealth: number;
  combatCycle: number;
}

export interface NpcType {
  id: number;
  name: string | null;
  op: Strings | null;
  vislevel: number;
  size: number;
}

export interface LocType {
  name: string | null;
  op: Strings | null;
  active: boolean;
  width: number;
  length: number;
  forceapproach: number;
  multiloc: Numbers | null;
  multivarbit: number;
}

export interface ObjType {
  id: number;
  name: string | null;
  op: Strings | null;
  iop: Strings | null;
  /** -1, except for the notes that banks give for items. */
  certtemplate: number;
}

export interface CollisionMap {
  flags: Numbers;
  testWall(x: number, z: number, dx: number, dz: number, shape: number, angle: number): boolean;
  testWDecor(x: number, z: number, dx: number, dz: number, shape: number, angle: number): boolean;
  testLoc(
    ...args: [x: number, z: number, dx: number, dz: number, w: number, l: number, side: number]
  ): boolean;
}

export interface World {
  wallType(level: number, x: number, z: number): number;
  sceneType(level: number, x: number, z: number): number;
  gdType(level: number, x: number, z: number): number;
  /** Takes z before x. */
  decorType(level: number, z: number, x: number): number;
  typeCode2(level: number, x: number, z: number, typecode: number): number;
}

interface LinkList<T> {
  tail(): T | null;
  prev(): T | null;
}

export interface GameClient {
  ingame: boolean;
  sceneState: number;
  loginUser: string;
  loginPass: string;
  loginMes1: string;
  loginMes2: string;
  idleTimer: number;
  /** From 128, the lowest view, to 383, the steepest. */
  orbitCameraPitch: number;
  /** When the last packet arrived. */
  timeoutTimer: number;
  midiActive: boolean;
  waveEnabled: boolean;
  errorStarted: boolean;
  errorLoading: boolean;
  errorHost: boolean;
  errorMessage: string | null;
  /** Downloads game files; `message` is its progress on the login screen. */
  onDemand: { message: string } | null;

  localPlayer: (ClientEntity & { name: string | null; combatLevel: number }) | null;
  selfSlot: number;
  mapBuildBaseX: number;
  mapBuildBaseZ: number;
  minusedlevel: number;
  /** Where the camera was at the last frame, and its angles of 2048 to a full turn. */
  camX: number;
  camY: number;
  camZ: number;
  camPitch: number;
  camYaw: number;
  npc: ArrayLike<(ClientEntity & { type: NpcType | null }) | null>;
  npcCount: number;
  npcIds: Numbers;
  players: ArrayLike<(ClientEntity & { name: string | null; combatLevel: number }) | null>;
  playerCount: number;
  playerIds: Numbers;
  world: World | null;
  collision: ArrayLike<CollisionMap | null>;
  groundObj: ArrayLike<
    ArrayLike<ArrayLike<LinkList<{ id: number; count: number }> | null>> | undefined
  >;
  statXP: Numbers;
  statBaseLevel: Numbers;
  statEffectiveLevel: Numbers;
  runenergy: number;
  runweight: number;
  var: Numbers;

  mainModalId: number;
  chatModalId: number;
  sideModalId: number;
  sideIcon: number[];
  activeIcon: number;
  tutComId: number;
  tutComMessage: string | null;
  tutFlashIcon: number;
  hintType: number;
  hintNpc: number;
  hintTileX: number;
  hintTileZ: number;
  chatType: Numbers;
  chatText: Strings;
  dialogInputOpen: boolean;
  resumedPauseButton: boolean;
  redrawChat: boolean;
  redrawSide: boolean;
  redrawIcons: boolean;
  keyQueue: number[];
  keyQueueWritePos: number;

  mouseX: number;
  mouseY: number;
  /** Which button is held down, or 0. */
  mouseButton: number;
  /** Where something is being dragged: 1 is the big window. It is 0 again once it has been let go. */
  objDragArea: number;
  objDragComId: number;
  objDragSlot: number;
  objDragCycle: number;
  /** Where the mouse took hold of it, and whether it has moved away from there. */
  objGrabX: number;
  objGrabY: number;
  objGrabThreshold: boolean;

  menuAction: WritableNumbers;
  menuParamA: WritableNumbers;
  menuParamB: WritableNumbers;
  menuParamC: WritableNumbers;

  login(user: string, pass: string, reconnect: boolean): Promise<void>;
  doAction(index: number): void | Promise<void>;
  tryMove(
    ...args: [
      fromX: number,
      fromZ: number,
      toX: number,
      toZ: number,
      nearest: boolean,
      width: number,
      length: number,
      angle: number,
      shape: number,
      side: number,
      type: number,
    ]
  ): boolean;
  /** The height of the ground, less the higher it is. */
  getAvH(sceneX: number, sceneZ: number, level: number): number;
  getIfActive(com: InterfaceType): boolean;
  getIfVar(com: InterfaceType, script: number): number;
}

export interface GameClientClass {
  loopCycle: number;
  drawCycle: number;
  readbit: Numbers;
}

export interface InterfaceType {
  id: number;
  clientCode: number;
  type: number;
  buttonType: number;
  hide: boolean;
  children: Numbers | null;
  /** Where it is, besides where the layer around it puts it. */
  x: number;
  y: number;
  /** In pixels, but for a grid of items in slots. */
  width: number;
  height: number;
  /** Where a layer puts its children. */
  childX: Numbers | null;
  childY: Numbers | null;
  scrollPos: number;
  scrollHeight: number;
  /** The gaps between the slots of a grid. */
  marginX: number;
  marginY: number;
  /** By how much the first slots are moved. */
  invBackgroundX: Numbers | null;
  invBackgroundY: Numbers | null;
  /** Whether the items of a grid can be dragged. */
  objSwap: boolean;
  linkObjType: Numbers | null;
  linkObjNumber: Numbers | null;
  objOps: boolean;
  objUse: boolean;
  iop: Strings | null;
  text: string | null;
  text2: string | null;
  /** Red, green and blue in one number. */
  colour: number;
  buttonText: string | null;
  targetVerb: string | null;
  targetBase: string | null;
  targetMask: number;
  scripts: ArrayLike<Numbers | null> | null;
  scriptOperand: Numbers | null;
  /** 4 if the picture is an item, which `model1Id` then names. */
  model1Type: number;
  model1Id: number;
}

/** What the page entry file hands over. */
export interface ClientParts {
  client: GameClient;
  Client: GameClientClass;
  IfType: { list: (InterfaceType | null | undefined)[] };
  LocType: { list(id: number): LocType };
  ObjType: { list(id: number): ObjType };
  VarBitType: { list: { basevar: number; startbit: number; endbit: number }[] };
  skillNames: string[];
  skillUsed: boolean[];
  canvas: HTMLCanvasElement;
  /** Lies over the game canvas and lets everything through. */
  overlay: HTMLCanvasElement;
}

const instanceFields: (keyof GameClient)[] = [
  'ingame',
  'sceneState',
  'loginUser',
  'loginPass',
  'loginMes1',
  'loginMes2',
  'idleTimer',
  'orbitCameraPitch',
  'timeoutTimer',
  'midiActive',
  'waveEnabled',
  'errorStarted',
  'errorLoading',
  'errorHost',
  'errorMessage',
  'onDemand',
  'localPlayer',
  'selfSlot',
  'mapBuildBaseX',
  'mapBuildBaseZ',
  'minusedlevel',
  'camX',
  'camY',
  'camZ',
  'camPitch',
  'camYaw',
  'npc',
  'npcCount',
  'npcIds',
  'players',
  'playerCount',
  'playerIds',
  'world',
  'collision',
  'groundObj',
  'statXP',
  'statBaseLevel',
  'statEffectiveLevel',
  'runenergy',
  'runweight',
  'var',
  'mainModalId',
  'chatModalId',
  'sideModalId',
  'sideIcon',
  'activeIcon',
  'tutComId',
  'tutComMessage',
  'tutFlashIcon',
  'hintType',
  'hintNpc',
  'hintTileX',
  'hintTileZ',
  'chatType',
  'chatText',
  'dialogInputOpen',
  'resumedPauseButton',
  'redrawChat',
  'redrawSide',
  'redrawIcons',
  'keyQueue',
  'keyQueueWritePos',
  'mouseX',
  'mouseY',
  'mouseButton',
  'objDragArea',
  'objDragComId',
  'objDragSlot',
  'objDragCycle',
  'objGrabX',
  'objGrabY',
  'objGrabThreshold',
  'menuAction',
  'menuParamA',
  'menuParamB',
  'menuParamC',
  'login',
  'doAction',
  'tryMove',
  'getAvH',
  'getIfActive',
  'getIfVar',
];

const classFields: (keyof GameClientClass)[] = ['loopCycle', 'drawCycle', 'readbit'];

export function missingFields({ client, Client, IfType }: ClientParts): string[] {
  return [
    ...instanceFields.filter((f) => !(f in client)).map((f) => `client.${f}`),
    ...classFields.filter((f) => !(f in Client)).map((f) => `Client.${f}`),
    ...('list' in IfType ? [] : ['IfType.list']),
  ];
}
