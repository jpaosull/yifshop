// "Spend X more for free delivery" with a progress bar. Pure presentation of freeDeliveryProgress().
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent } from "@/components/ui/card";
import { Progress, ProgressLabel } from "@/components/ui/progress";
import type { FreeDelivery } from "@/lib/checkout/free-delivery";

export function FreeDeliveryNudge({
  progress,
  fmt,
}: {
  progress: FreeDelivery;
  fmt: (minor: number) => string;
}) {
  if (progress.state === "reached") {
    return (
      <Alert className="rounded-xl p-4">
        <AlertDescription className="text-[15px] leading-snug font-semibold text-foreground">
          You get free delivery
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <Card className="rounded-xl shadow-none ring-1 ring-border [--card-spacing:--spacing(4)]">
      <CardContent>
        <Progress value={progress.percent} className="gap-2 [&_[data-slot=progress-track]]:h-2">
          <ProgressLabel className="w-full text-[15px] leading-snug font-semibold">
            Spend {fmt(progress.remainingMinor)} more for free delivery
          </ProgressLabel>
        </Progress>
      </CardContent>
    </Card>
  );
}
