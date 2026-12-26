import { callItem, noted, type Button, type ItemSlot, type OpenWindow } from '@harness/protocol';
import type { ClientParts, InterfaceType, ObjType } from './client-access.ts';

const PLAIN_MODEL = 1;
const ITEM_MODEL = 4;
const ACCEPT_DESIGN = 326; // ClientCode.CC_ACCEPT_DESIGN
const kinds: Record<number, Button['kind']> = {
  1: 'press',
  2: 'spell',
  3: 'close',
  4: 'toggle',
  5: 'select',
  6: 'continue',
};
/** Friends, ignore and report-abuse controls, and logging out, are not for the AI. */
const offLimits = (code: number) =>
  (code >= 1 && code <= 205) || (code >= 401 && code <= 503) || code >= 600;

/** Remove colour codes such as @blu@, and join the lines. */
export const plain = (text: string) =>
  text
    .replace(/@\w{3}@/g, '')
    .replaceAll('\\n', ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** The game calls a note the same as the item that it stands for. */
export const nameOf = ({ id, name, certtemplate }: ObjType) =>
  name && certtemplate !== -1 ? noted(name) : callItem(id, name ?? '');

export interface MenuEntry {
  option: string;
  /** From MiniMenuAction.ts. */
  action: number;
}

export function menu(options: ArrayLike<string | null> | null, actions: number[]): MenuEntry[] {
  return actions.flatMap((action, i) => {
    const option = options?.[i];
    return option ? [{ option, action }] : [];
  });
}

/** The menu of an item in a window or tab, in the order the client shows it. */
export function itemMenu(com: InterfaceType, obj: ObjType): MenuEntry[] {
  const own = com.objOps ? menu(obj.iop, [694, 962, 795, 681, 100]) : [];
  if (com.objOps && !obj.iop?.[4]) own.push({ option: 'Drop', action: 100 });
  return [...menu(com.iop, [582, 113, 555, 331, 354]), ...own];
}

/** Reads the client's interfaces. */
export function createWindows({ client, IfType, ObjType }: ClientParts) {
  /** All visible parts of an interface, in drawing order. */
  function parts(root: number): InterfaceType[] {
    const found: InterfaceType[] = [];
    const visit = (id: number, depth: number) => {
      const com = IfType.list[id];
      if (!com || depth > 10) return;
      if (com.type !== 0) found.push(com);
      else if (!com.hide)
        for (const child of Array.from(com.children ?? [])) visit(child, depth + 1);
    };
    if (root !== -1) visit(root, 0);
    return found;
  }

  function text(com: InterfaceType): string {
    const shown = (client.getIfActive(com) && com.text2) || com.text || '';
    return plain(
      shown.replace(/%([1-5])/g, (_, n: string) => {
        const value = client.getIfVar(com, Number(n) - 1);
        return value < 999_999_999 ? String(value) : '*';
      }),
    );
  }

  function buttons(all: InterfaceType[]): Button[] {
    return all.flatMap((com) => {
      const kind = kinds[com.buttonType];
      if (!kind || offLimits(com.clientCode)) return [];
      if (kind === 'continue' && client.resumedPauseButton) return [];
      const script = com.scripts?.[0];
      const variable = script?.[0] === 5 ? script[1] : undefined;
      const value = com.scriptOperand?.[0];
      const label =
        kind === 'spell' ? com.targetBase : (com.type === 4 && text(com)) || com.buttonText;
      return {
        component: com.id,
        kind,
        text: plain(label ?? ''),
        sets:
          (kind === 'select' || kind === 'toggle') && variable !== undefined && value !== undefined
            ? { variable, value }
            : null,
        ...((kind === 'select' || kind === 'toggle') && client.getIfActive(com) && { on: true }),
      };
    });
  }

  function items(com: InterfaceType, id: (slot: number) => string): ItemSlot[] {
    return Array.from(com.linkObjType ?? []).flatMap((type, slot) => {
      if (type <= 0) return [];
      const obj = ObjType.list(type - 1);
      return {
        id: id(slot),
        name: nameOf(obj),
        count: com.linkObjNumber?.[slot] ?? 1,
        options: itemMenu(com, obj).map((entry) => entry.option),
      };
    });
  }

  /** The first grid of items in an interface: the inventory or worn items in their tabs. */
  const grid = (root: number) => parts(root).find((com) => com.type === 2);

  return {
    parts,
    text,
    buttons,
    items,
    grid,

    window(root: number): OpenWindow | null {
      if (root === -1) return null;
      const all = parts(root);
      const models = all.filter((c) => c.model1Type === ITEM_MODEL).map((c) => c.model1Id);
      const pictures = all.filter((c) => c.type === 6 && c.model1Type === PLAIN_MODEL);
      return {
        component: root,
        text: all
          .filter((com) => com.type === 4)
          .map(text)
          .filter(Boolean),
        buttons: buttons(all),
        items: all
          .filter((com) => com.type === 2)
          .flatMap((com) => items(com, (slot) => `c${com.id}_${slot}`)),
        design: all.some((com) => com.clientCode === ACCEPT_DESIGN),
        ...(models.length > 0 && { models }),
        ...(pictures.length > 0 && {
          pictures: Object.fromEntries(pictures.map((c) => [c.id, c.model1Id])),
        }),
      };
    },
  };
}

export type Windows = ReturnType<typeof createWindows>;
