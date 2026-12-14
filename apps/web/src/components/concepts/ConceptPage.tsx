"use client";

import { useLiveSession } from "@/lib/use-live-session";
import { HrDisclaimer, showsSimulatedHr } from "../HrProvenance";
import { Instrument } from "./Instrument";
import { Lab } from "./Lab";
import type { ConceptId } from "./catalog";
import { ConceptHeader, PreviewNav, useTheme } from "./shared";
import { LiveRefined } from "./LiveRefined";
import { Tactical } from "./Tactical";

export interface ConceptProps {
  live: ReturnType<typeof useLiveSession>;
}

const BODY: Record<ConceptId, (p: ConceptProps) => React.ReactNode> = { instrument: Instrument, tactical: Tactical, lab: Lab, live: LiveRefined };

/** P02-M02/M03: one design preview, driven by the real live pipeline for a session. A preview, not the final interface. */
export function ConceptPage({ sessionId, concept }: { sessionId: string; concept: ConceptId }) {
  const live = useLiveSession(sessionId);
  const [theme, setTheme] = useTheme();
  const Body = BODY[concept];
  return (
    <div className="concept min-h-full flex-1" data-theme={theme}>
      <ConceptHeader
        concept={concept}
        session={live.session}
        counts={live.counts}
        socket={live.socket}
        endedAt={live.endedAt}
        now={live.now}
        theme={theme}
        setTheme={setTheme}
      />
      {showsSimulatedHr(live.session?.synthetic, live.list) && <div className="px-4 pb-1"><HrDisclaimer /></div>}
      {live.error ? (
        <p role="alert" className="px-4">{live.error}</p>
      ) : live.list.length === 0 ? (
        <p className="card mx-4 p-4">
          Waiting for devices. Connect the phantom squad with{" "}
          <code className="num">docker compose run --rm simulator --session {sessionId}</code>.
        </p>
      ) : (
        <Body live={live} />
      )}
      <PreviewNav sessionId={sessionId} concept={concept} theme={theme} />
    </div>
  );
}
