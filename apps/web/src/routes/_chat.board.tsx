import { createFileRoute } from "@tanstack/react-router";

import { MissionControlBoard } from "../components/MissionControlBoard";

export const Route = createFileRoute("/_chat/board")({
  component: MissionControlBoard,
});
