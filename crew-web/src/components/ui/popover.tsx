import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { cn } from "~/lib/utils";
import { renderClosingPositioner } from "./closing-positioner";

const Popover = PopoverPrimitive.Root;
const PopoverTrigger = PopoverPrimitive.Trigger;
const PopoverClose = PopoverPrimitive.Close;

function PopoverPopup({
  className,
  children,
  side = "top",
  sideOffset = 6,
  align = "start",
  alignOffset = 0,
  ...props
}: PopoverPrimitive.Popup.Props & {
  side?: PopoverPrimitive.Positioner.Props["side"];
  sideOffset?: PopoverPrimitive.Positioner.Props["sideOffset"];
  align?: PopoverPrimitive.Positioner.Props["align"];
  alignOffset?: PopoverPrimitive.Positioner.Props["alignOffset"];
}) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Positioner
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignOffset={alignOffset}
        className="z-[135]"
        data-slot="popover-positioner"
        render={renderClosingPositioner}
      >
        <PopoverPrimitive.Popup
          data-slot="popover-popup"
          className={cn(
            "dropdown-glass origin-(--transform-origin) rounded-xl p-3 text-popover-foreground shadow-[0_14px_36px_-14px_rgb(0_0_0/50%)] outline-none dark:shadow-[0_18px_42px_-14px_rgb(0_0_0/80%)] [-webkit-app-region:no-drag]",
            className,
          )}
          {...props}
        >
          {children}
        </PopoverPrimitive.Popup>
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  );
}

export { Popover, PopoverTrigger, PopoverPopup, PopoverClose };
