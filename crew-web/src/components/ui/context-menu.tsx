import { ContextMenu as ContextMenuPrimitive } from "@base-ui/react/context-menu";
import type * as React from "react";
import { cn } from "~/lib/utils";
import { renderClosingPositioner } from "./closing-positioner";

const ContextMenu = ContextMenuPrimitive.Root;
const ContextMenuTrigger = ContextMenuPrimitive.Trigger;
const ContextMenuGroup = ContextMenuPrimitive.Group;

function ContextMenuGroupLabel({
  className,
  ...props
}: ContextMenuPrimitive.GroupLabel.Props) {
  return (
    <ContextMenuPrimitive.GroupLabel
      data-slot="context-menu-group-label"
      className={cn("px-2 py-1 text-[11px] font-medium text-muted-foreground", className)}
      {...props}
    />
  );
}

function ContextMenuPopup({
  className,
  children,
  align = "start",
  side = "bottom",
  sideOffset = 2,
  alignOffset = 0,
  ...props
}: ContextMenuPrimitive.Popup.Props & {
  align?: ContextMenuPrimitive.Positioner.Props["align"];
  side?: ContextMenuPrimitive.Positioner.Props["side"];
  sideOffset?: ContextMenuPrimitive.Positioner.Props["sideOffset"];
  alignOffset?: ContextMenuPrimitive.Positioner.Props["alignOffset"];
}) {
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        className="z-[140] select-none"
        data-slot="context-menu-positioner"
        render={renderClosingPositioner}
      >
        <ContextMenuPrimitive.Popup
          data-context-menu-popup
          data-slot="context-menu-popup"
          className={cn(
            "dropdown-glass relative flex min-w-[180px] max-w-[calc(100vw-2rem)] origin-(--transform-origin) flex-col rounded-lg p-1 text-popover-foreground shadow-[0_12px_32px_-12px_rgb(0_0_0/45%)] outline-none dark:shadow-[0_14px_36px_-12px_rgb(0_0_0/75%)] [-webkit-app-region:no-drag]",
            className,
          )}
          {...props}
        >
          <div className="max-h-(--available-height) overflow-y-auto">{children}</div>
        </ContextMenuPrimitive.Popup>
      </ContextMenuPrimitive.Positioner>
    </ContextMenuPrimitive.Portal>
  );
}

function ContextMenuItem({
  className,
  variant = "default",
  ...props
}: ContextMenuPrimitive.Item.Props & {
  variant?: "default" | "destructive";
}) {
  return (
    <ContextMenuPrimitive.Item
      data-slot="context-menu-item"
      className={cn(
        "flex min-h-7 cursor-pointer items-center gap-2 rounded-md px-2.5 py-1 text-xs outline-none transition-colors data-disabled:pointer-events-none data-disabled:opacity-45 [&_svg]:pointer-events-none [&_svg]:size-3.5 [&_svg]:shrink-0",
        variant === "destructive"
          ? "text-destructive-foreground data-highlighted:bg-destructive/12"
          : "text-popover-foreground data-highlighted:bg-accent data-highlighted:text-accent-foreground",
        className,
      )}
      {...props}
    />
  );
}

function ContextMenuSeparator({
  className,
  ...props
}: ContextMenuPrimitive.Separator.Props) {
  return (
    <ContextMenuPrimitive.Separator
      data-slot="context-menu-separator"
      className={cn("my-1 h-px bg-border/80", className)}
      {...props}
    />
  );
}

export {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuPopup,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuGroup,
  ContextMenuGroupLabel,
};
export type { React };
