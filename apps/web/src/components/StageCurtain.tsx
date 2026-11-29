import { T } from "gt-react";

import { APP_DISPLAY_NAME } from "../branding";
import { updateClientSettings, useClientSettings } from "../hooks/useSettings";
import { Button } from "./ui/button";

/** Stage mode: one plain screen over the window, toasts and dialogs, so nothing private shows while presenting. */
export function StageCurtain() {
  const on = useClientSettings((settings) => settings.stageMode);
  if (!on) return null;
  return (
    <div className="drag-region fixed inset-0 z-[110] flex flex-col items-center justify-center gap-6 bg-background">
      <p className="text-2xl font-medium text-muted-foreground">{APP_DISPLAY_NAME}</p>
      <Button variant="outline" onClick={() => void updateClientSettings({ stageMode: false })}>
        <T>Leave stage mode</T>
      </Button>
    </div>
  );
}
