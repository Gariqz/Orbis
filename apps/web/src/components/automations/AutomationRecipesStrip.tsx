import { describeCronExpression } from "@t3tools/shared/cron";
import {
  BUILTIN_AUTOMATION_RECIPES,
  type AutomationRecipe,
  type AutomationRecipeCategory,
} from "@t3tools/shared/harnessPacks";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import {
  ActivityIcon,
  ArrowRightIcon,
  BookOpenIcon,
  CalendarClockIcon,
  GitBranchIcon,
  ListTodoIcon,
  ShieldCheckIcon,
  SunIcon,
  WrenchIcon,
  type LucideIcon,
} from "lucide-react";

import { Badge } from "../ui/badge";

const CATEGORY_META: Readonly<
  Record<
    AutomationRecipeCategory,
    {
      readonly label: string | Msg;
      readonly Icon: LucideIcon;
    }
  >
> = {
  digest: { label: msg({ context: "automation recipe category" })`Digest`, Icon: SunIcon },
  ci: { label: msg({ context: "automation recipe category" })`CI`, Icon: WrenchIcon },
  backlog: { label: msg({ context: "automation recipe category" })`Backlog`, Icon: ListTodoIcon },
  security: {
    label: msg({ context: "automation recipe category" })`Security`,
    Icon: ShieldCheckIcon,
  },
  memory: { label: msg({ context: "automation recipe category" })`Memory`, Icon: BookOpenIcon },
  monitor: { label: msg({ context: "automation recipe category" })`Monitor`, Icon: ActivityIcon },
};

function recipeScheduleSummary(
  recipe: AutomationRecipe,
  resolve: ReturnType<typeof useMessages>,
): string {
  if (recipe.kind === "event_hook") {
    return recipe.eventHookKind ?? resolve(msg("Event hook"));
  }
  const schedule = recipe.schedule;
  if (!schedule) return resolve(msg("Schedule"));
  if (schedule.type === "cron") return describeCronExpression(schedule.expression);
  if (schedule.type === "digest") {
    return schedule.expression
      ? describeCronExpression(schedule.expression)
      : resolve(msg("Daily digest"));
  }
  if (schedule.type === "url_watch") {
    const minutes = Math.max(1, Math.round(schedule.everyMs / 60_000));
    return resolve(msg`Every ${{ minutes }} min`);
  }
  if (schedule.type === "interval") {
    const minutes = Math.max(1, Math.round(schedule.everyMs / 60_000));
    return resolve(msg`Every ${{ minutes }} min`);
  }
  return schedule.timeOfDay;
}

function recipeDeliveryLabel(
  recipe: AutomationRecipe,
  resolve: ReturnType<typeof useMessages>,
): string | null {
  const targets = recipe.deliveryPolicy?.targetKinds ?? [];
  if (targets.includes("channel") && targets.includes("obsidian_daily_log")) {
    return resolve(msg("Channel + Obsidian"));
  }
  if (targets.includes("channel")) return resolve(msg("Channel"));
  if (targets.includes("obsidian_daily_log")) return resolve(msg("Obsidian"));
  if (targets.includes("approval_gateway")) return resolve(msg("Gateway"));
  return null;
}

export function AutomationRecipesStrip({
  onSelectRecipe,
}: {
  readonly onSelectRecipe: (recipe: AutomationRecipe) => void;
}) {
  const gt = useGT();
  const messages = useMessages();

  return (
    <section aria-labelledby="automation-recipes-heading" className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-center gap-2">
          <CalendarClockIcon className="size-4 text-muted-foreground" aria-hidden />
          <h2 id="automation-recipes-heading" className="text-sm font-semibold text-foreground">
            <T>1-click recipes</T>
          </h2>
        </div>
        <p className="text-xs text-muted-foreground">
          <T>Start with pre-filled cadence, worktree, and delivery defaults.</T>
        </p>
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {BUILTIN_AUTOMATION_RECIPES.map((recipe) => {
          const category = CATEGORY_META[recipe.category];
          const CategoryIcon = category.Icon;
          const scheduleSummary = recipeScheduleSummary(recipe, messages);
          const deliveryLabel = recipeDeliveryLabel(recipe, messages);

          return (
            <button
              key={recipe.id}
              type="button"
              onClick={() => onSelectRecipe(recipe)}
              aria-label={gt`Use recipe: ${{ name: recipe.name }}`}
              className="group flex flex-col justify-between gap-3 rounded-xl border border-border/70 bg-card/60 p-3.5 text-left transition-colors hover:border-border hover:bg-accent/40 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <Badge variant="secondary" size="sm">
                    <CategoryIcon className="size-3" aria-hidden />
                    {messages(category.label)}
                  </Badge>
                  <span className="truncate font-mono text-2xs text-muted-foreground">
                    {scheduleSummary}
                  </span>
                </div>
                <div className="space-y-1">
                  <p className="text-sm font-medium leading-snug text-foreground">{recipe.name}</p>
                  <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                    {recipe.description}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <div className="flex flex-wrap items-center gap-1">
                  {recipe.useWorktree ? (
                    <Badge variant="outline" size="sm">
                      <GitBranchIcon className="size-2.5" aria-hidden />
                      <T>Worktree</T>
                    </Badge>
                  ) : null}
                  {recipe.allProjects ? (
                    <Badge variant="outline" size="sm">
                      <T>All projects</T>
                    </Badge>
                  ) : null}
                  {deliveryLabel ? (
                    <Badge variant="outline" size="sm">
                      {deliveryLabel}
                    </Badge>
                  ) : null}
                </div>
                <span className="inline-flex items-center gap-1 text-2xs font-medium text-muted-foreground transition-colors group-hover:text-foreground">
                  <T>Use</T>
                  <ArrowRightIcon className="size-3" aria-hidden />
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}
