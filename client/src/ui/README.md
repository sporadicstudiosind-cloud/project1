# UI kit (`client/src/ui`)

Import everything from `ui/`. The stylesheet loads with the barrel.

```ts
import { toast, confirmDialog, promptDialog, Menu, useContextMenu, Tooltip, UiHosts,
         Skeleton, Kbd, EmptyState, Spinner, useFocusTrap } from '../ui'
```

Mount the hosts once near the app root (SHELL does this in `App.tsx`):

```tsx
<UiHosts />   // = <ToastHost /> + <DialogHost />
```

## Toasts

`toast` is a module-level API. It works from anywhere, with no context. Each call returns the toast id.

```ts
toast.success('Saved')
toast.info('Sync paused', { duration: 6000 })
toast.error('Could not send message')          // assertive live region, stays 8 s
const id = toast.action('Message deleted', {   // undo-style
  label: 'Undo',
  onClick: () => restore(),
  duration: 6000,
})
toast.dismiss(id)                              // or toast.dismiss() to clear all
```

Success and info use a polite live region (`role="status"`). Errors use an assertive one (`role="alert"`).
At most four toasts show at once. Hover or focus pauses the timer. `duration: 0` keeps a toast until closed.

## Dialogs

`confirmDialog` and `promptDialog` return promises. Dialogs queue, so only one shows at a time.

```ts
const ok = await confirmDialog({
  title: 'Delete message?',
  body: 'This cannot be undone.',
  confirmLabel: 'Delete',
  danger: true,                 // danger-styled button, Cancel is focused first
})
if (!ok) return

const name = await promptDialog({
  title: 'Rename group',
  label: 'Group name',
  initial: group.name,
  placeholder: 'Untitled',
  multiline: false,             // true: textarea, Ctrl/Cmd+Enter submits
})
if (name === null) return       // Cancel, Escape or scrim click; the value is not trimmed
```

Use these instead of `window.confirm` / `alert` / `prompt`.

## Menu

Arrow keys, Home and End move between items. Enter or Space activates. Typing letters jumps to a matching
item. Escape or Tab closes it, and focus returns to the trigger. An outside click or a scroll closes it.
Near the viewport edge it flips and clamps. On touch devices (`hover: none`) it becomes a bottom sheet.

```tsx
const [anchor, setAnchor] = useState<HTMLElement | null>(null)

<button aria-haspopup="menu" aria-expanded={!!anchor}
  onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}>
  <Icon name="more-horizontal" />
</button>
{anchor && (
  <Menu
    anchor={anchor}                  // an Element, or {x, y} for a point
    onClose={() => setAnchor(null)}
    label="Conversation options"
    items={[
      { label: 'Pin', icon: 'pin', onSelect: pin, testid: 'menu-pin' },
      { label: 'Mute', icon: 'bell-off', onSelect: mute, shortcut: 'M' },
      { separator: true },
      { label: 'Delete', icon: 'trash', danger: true, onSelect: remove },
      { label: 'Locked', disabled: true },
    ]}
  />
)}
```

`MenuItem`: `{ label?, icon?: IconName | ReactNode, onSelect?, danger?, disabled?, shortcut?, separator?, testid? }`.
`testid` becomes `data-testid` on the item. `shortcut` is display only and hidden from screen readers.

Context menus:

```tsx
const ctx = useContextMenu()
<div onContextMenu={(e) => ctx.open(e, items)}>...</div>
{ctx.menu}
```

`ctx.open(source, items)` accepts a mouse event or an element. It calls `preventDefault` and
`stopPropagation`. `ctx.close()` and `ctx.isOpen` are also returned.

## Tooltip

```tsx
<Tooltip label="Copy message">
  <button className="icon-btn" aria-label="Copy message"><Icon name="copy" /></button>
</Tooltip>
```

Shows after a 400 ms hover delay, or at once on keyboard focus. Escape dismisses it. The child receives
`aria-describedby`. Do not also set a native `title`, because that shows a second tooltip. Keep
`aria-label` for the accessible name. The child must be a single element that accepts event handlers.

## Other primitives

```tsx
<Skeleton w="60%" h={14} radius={6} />      // loading placeholder, static under reduced motion
<Kbd>Ctrl</Kbd>
<EmptyState
  icon="search"                              // icon name or any node
  title="No results"
  body="Try a different search."
  action={<button className="btn" onClick={reset}>Clear filters</button>}
/>
<Spinner size={20} label="Loading messages" />  // role="status"
```

## Focus

```ts
useFocusTrap(ref, active)   // moves focus in when active, traps Tab, restores focus on deactivate
useEscape(onClose, active)  // Escape closes the topmost overlay only
```

`Modal` (`components/Modal.tsx`) already uses both. Its props are `title`, `onClose`, `children`, and an
optional `layer="top"` for stacking above admin overlays. The dialog container needs `tabIndex={-1}`. Put
`data-autofocus` on an element to choose the initial focus target.

## Icons

Icon names are listed in the comment at the top of `components/Icon.tsx`. Use `isIconName(name)` to check a
string before rendering it as an icon.

## Notes

- Colours come from design tokens (`var(--surface)`, `--text`, `--text-muted`, `--border`, `--accent`,
  `--danger`, `--shadow-2`, `--radius-lg`, ...). Each has a system-colour fallback.
- z-index: menus 90, tooltips 95, toasts 100, top-layer dialogs 80.
- Animations are disabled under `prefers-reduced-motion: reduce`.
