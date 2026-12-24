/**
 * The only place that names the client's private fields.
 *
 * TypeScript's `private` does not exist at run time, and the harness build keeps property
 * names. A client update can still rename a field, so `missingFields` checks them all.
 */
export interface GameClient {
  ingame: boolean;
  sceneState: number;
  loginUser: string;
  loginPass: string;
  loginMes1: string;
  loginMes2: string;
  idleTimer: number;
  midiActive: boolean;
  waveEnabled: boolean;
  errorStarted: boolean;
  errorLoading: boolean;
  errorHost: boolean;
  errorMessage: string | null;
  /** Downloads game files; `message` is its progress on the login screen. */
  onDemand: { message: string } | null;
  menuAction: number[];
  menuParamA: number[];
  menuParamB: number[];
  menuParamC: number[];
  login(user: string, pass: string, reconnect: boolean): Promise<void>;
  doAction(index: number): void | Promise<void>;
}

export interface GameClientClass {
  loopCycle: number;
  drawCycle: number;
}

export interface InterfaceType {
  id: number;
  clientCode: number;
}

/** What the page entry file hands over. */
export interface ClientParts {
  client: GameClient;
  Client: GameClientClass;
  IfType: { list: (InterfaceType | null | undefined)[] };
  canvas: HTMLCanvasElement;
}

const instanceFields: (keyof GameClient)[] = [
  'ingame',
  'sceneState',
  'loginUser',
  'loginPass',
  'loginMes1',
  'loginMes2',
  'idleTimer',
  'midiActive',
  'waveEnabled',
  'errorStarted',
  'errorLoading',
  'errorHost',
  'errorMessage',
  'onDemand',
  'menuAction',
  'menuParamA',
  'menuParamB',
  'menuParamC',
  'login',
  'doAction',
];

const classFields: (keyof GameClientClass)[] = ['loopCycle', 'drawCycle'];

export function missingFields({ client, Client, IfType }: ClientParts): string[] {
  return [
    ...instanceFields.filter((f) => !(f in client)).map((f) => `client.${f}`),
    ...classFields.filter((f) => !(f in Client)).map((f) => `Client.${f}`),
    ...('list' in IfType ? [] : ['IfType.list']),
  ];
}
