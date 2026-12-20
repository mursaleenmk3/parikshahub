import { useState, useEffect, type FormEvent } from "react";
import { api } from "./api";

const EXAM_ID = "EXAM-2026";

type Candidate = {
  applicationId: string;
  candidateName: string;
  shiftNumber: number;
};

type Revision = {
  id: string;
  version: number;
  status: string;
  scheduledAt: string | null;
};

type AllocationRun = {
  id: string;
  status: string;
};

type Batch = {
  id: string;
  status: string;
};

async function checksum(bytes: Uint8Array) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new Uint8Array(bytes).buffer
  );

  return Array.from(new Uint8Array(hash))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

const sleep = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));

export default function AdminPortal() {
  const [adminKey, setAdminKey] = useState("");
  const [connected, setConnected] = useState(false);

  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [revisions, setRevisions] = useState<Revision[]>([]);
  const [run, setRun] = useState<AllocationRun | null>(null);

  const [publishTime, setPublishTime] = useState("");
  const [qrToken, setQrToken] = useState("");

  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const latest = revisions[0];

  async function refresh() {
    const [candidateList, revisionList] = await Promise.all([
      api<Candidate[]>(
        "evaluation",
        `/admin/exams/${EXAM_ID}/candidates`,
        { adminKey }
      ),

      api<Revision[]>(
        "evaluation",
        `/admin/exams/${EXAM_ID}/revisions`,
        { adminKey }
      ),
    ]);

    setCandidates(candidateList);
    setRevisions(revisionList);

    if (run?.id) {
      const status = await api<AllocationRun>(
        "logistics",
        `/admin/allocation-runs/${run.id}`,
        { adminKey }
      );

      setRun(status);
    }
  }

  useEffect(() => {
    if (!connected) return;

    const timer = setInterval(() => {
      void refresh().catch(console.error);
    }, 3000);

    return () => clearInterval(timer);
  }, [connected, adminKey, run?.id]);

  async function execute(action: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    setError("");

    try {
      await action();
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : "Request failed"
      );
    } finally {
      setBusy(false);
    }
  }

  function connect(event: FormEvent) {
    event.preventDefault();

    void execute(async () => {
      await refresh();

      setConnected(true);
      setMessage("Admin connected");
    });
  }

  function allocate() {
    void execute(async () => {
      const allocation = await api<AllocationRun>(
        "logistics",
        "/admin/allocate",
        {
          method: "POST",
          adminKey,
          body: JSON.stringify({ examId: EXAM_ID }),
        }
      );

      setRun(allocation);
      setMessage(`Allocation job queued: ${allocation.id}`);
    });
  }

  function generateCards() {
    void execute(async () => {
      const result = await api<{
        cardsCreated: number;
        jobsCreated: number;
      }>(
        "logistics",
        "/admin/admit-cards",
        {
          method: "POST",
          adminKey,
          body: JSON.stringify({ examId: EXAM_ID }),
        }
      );

      setMessage(
        `${result.jobsCreated} admit card jobs queued`
      );
    });
  }

  function uploadDemoResponses() {
    void execute(async () => {
      const current = await api<Candidate[]>(
        "evaluation",
        `/admin/exams/${EXAM_ID}/candidates`,
        { adminKey }
      );

      if (current.length === 0) {
        throw new Error("No allocated candidates");
      }

      const shifts = [
        ...new Set(current.map((c) => c.shiftNumber)),
      ];

      for (const shift of shifts) {
        const sheets = current
          .filter((c) => c.shiftNumber === shift)
          .sort((a, b) =>
            a.applicationId.localeCompare(b.applicationId)
          )
          .map((candidate) => {
            const seed = [...candidate.applicationId]
              .reduce(
                (sum, character) =>
                  sum + character.charCodeAt(0),
                0
              );

            return {
              applicationId: candidate.applicationId,

              sourceSheetId:
                `SCAN-${candidate.applicationId}`,

              answers: Array.from(
                { length: 150 },
                (_, index) =>
                  index % (5 + seed % 5) === 0
                    ? "B"
                    : index % 11 === 0
                      ? null
                      : "A"
              ),
            };
          });

        const content = new TextEncoder().encode(
          JSON.stringify(sheets)
        );

        const chunkSize = Math.ceil(content.length / 3);
        const chunks: Uint8Array[] = [];

        for (
          let index = 0;
          index < content.length;
          index += chunkSize
        ) {
          chunks.push(
            content.slice(index, index + chunkSize)
          );
        }

        const batch = await api<Batch>(
          "evaluation",
          "/admin/batches",
          {
            method: "POST",
            adminKey,
            body: JSON.stringify({
              examId: EXAM_ID,
              hubId: "DEMO-HUB",
              shiftNumber: shift,
              checksum: await checksum(content),
              expectedChunks: chunks.length,
            }),
          }
        );

        const status = await api<{
          missingChunks: number[];
        }>(
          "evaluation",
          `/admin/batches/${batch.id}`,
          { adminKey }
        );

        for (const index of status.missingChunks) {
          const chunk = chunks[index];

          await api(
            "evaluation",
            `/admin/batches/${batch.id}/chunks/${index}`,
            {
              method: "PUT",
              adminKey,

              headers: {
                "Content-Type": "application/octet-stream",
                "x-chunk-checksum": await checksum(chunk),
              },

              body: new Uint8Array(chunk).buffer,
            }
          );
        }

        await api(
          "evaluation",
          `/admin/batches/${batch.id}/finalize`,
          {
            method: "POST",
            adminKey,
          }
        );

        let completed = false;

        for (let attempt = 0; attempt < 30; attempt++) {
          const currentBatch = await api<Batch>(
            "evaluation",
            `/admin/batches/${batch.id}`,
            { adminKey }
          );

          if (currentBatch.status === "COMPLETED") {
            completed = true;
            break;
          }

          await sleep(1000);
        }

        if (!completed) {
          throw new Error("Batch processing still pending");
        }
      }

      setMessage(
        "Demo answer sheets uploaded and processed"
      );

      await refresh();
    });
  }

  function createKeysAndScore(revised = false) {
    void execute(async () => {
      if (candidates.length === 0) {
        throw new Error("Allocate candidates first");
      }

      const shifts = [
        ...new Set(candidates.map((c) => c.shiftNumber)),
      ].sort((a, b) => a - b);

      const selectedShifts = revised
        ? [shifts[0]]
        : shifts;

      for (const shift of selectedShifts) {
        const questions = Array.from(
          { length: 150 },
          (_, index) => ({
            correctOptions: index === 4
              ? ["A", "B"]
              : ["A"],
            dropped: false,
          })
        );

        if (revised) {
          questions[0].correctOptions = ["B"];
          questions[1].correctOptions = ["B"];
          questions[2].correctOptions = ["B"];

          questions[3] = {
            correctOptions: [],
            dropped: true,
          };
        }

        await api("evaluation", "/admin/keys", {
          method: "POST",
          adminKey,

          body: JSON.stringify({
            examId: EXAM_ID,
            shiftNumber: shift,
            questions,
            isFinal: true,
            reason: revised
              ? "Three corrected answers and one dropped question"
              : "Initial final answer key",
          }),
        });
      }

      const revision = await api<Revision>(
        "evaluation",
        "/admin/results/revisions",
        {
          method: "POST",
          adminKey,
          body: JSON.stringify({
            examId: EXAM_ID,
            reason: revised
              ? "Revised answer key"
              : "Initial scoring",
          }),
        }
      );

      setMessage(
        `Result revision ${revision.version} queued`
      );

      await refresh();
    });
  }

  function publishResult() {
    if (!latest) return;

    void execute(async () => {
      const result = await api<Revision>(
        "evaluation",
        `/admin/results/${latest.id}/schedule`,
        {
          method: "POST",
          adminKey,
          body: JSON.stringify({
            scheduledAt: publishTime
              ? new Date(publishTime).toISOString()
              : new Date().toISOString(),
          }),
        }
      );

      setMessage(
        `Result revision ${result.version}: ${result.status}`
      );

      await refresh();
    });
  }

  function verifyQR() {
    void execute(async () => {
      const response = await api<{ valid: boolean }>(
        "logistics",
        `/verify/admit-card/${encodeURIComponent(qrToken)}`
      );

      setMessage(
        response.valid
          ? "Admit card is valid"
          : "Admit card is invalid"
      );
    });
  }

  const feedback = (
    <>
      {error && <p className="error">{error}</p>}
      {message && <p className="success">{message}</p>}
    </>
  );

  if (!connected) {
    return (
      <section className="card auth-card">
        <h2>Admin Portal</h2>

        <form onSubmit={connect}>
          <label>Admin access key</label>

          <input
            type="password"
            required
            value={adminKey}
            onChange={(e) => setAdminKey(e.target.value)}
          />

          <button disabled={busy}>
            Connect
          </button>
        </form>

        {feedback}
      </section>
    );
  }

  return (
    <>
      <div className="toolbar">
        <div>
          <h2>Examination Administration</h2>
          <p>{EXAM_ID}</p>
        </div>

        <button
          className="secondary"
          onClick={() => {
            setConnected(false);
            setAdminKey("");
          }}
        >
          Disconnect
        </button>
      </div>

      {feedback}

      <div className="dashboard-grid">
        <section className="card">
          <h3>Seat Allocation</h3>

          <p>
            Last job: {run?.status ?? "Not started"}
          </p>

          <p>Imported candidates: {candidates.length}</p>

          <button disabled={busy} onClick={allocate}>
            Run Allocation
          </button>
        </section>

        <section className="card">
          <h3>Admit Card Generation</h3>

          <p>Queue PDFs for allocated candidates.</p>

          <button
            disabled={busy}
            onClick={generateCards}
          >
            Generate Admit Cards
          </button>
        </section>

        <section className="card">
          <h3>Answer Sheet Upload</h3>

          <p>
            Simulated scanned responses for {candidates.length} candidates.
          </p>

          <button
            disabled={busy || candidates.length === 0}
            onClick={uploadDemoResponses}
          >
            Upload Demo Response Batches
          </button>
        </section>

        <section className="card">
          <h3>Scoring and Answer Keys</h3>

          <p>
            Latest revision: {latest?.version ?? "None"}
          </p>

          <p>Status: {latest?.status ?? "Not started"}</p>

          <button
            disabled={busy || candidates.length === 0}
            onClick={() => createKeysAndScore(false)}
          >
            Create Keys & Score
          </button>

          <button
            className="secondary"
            disabled={
              busy || !latest || latest.status === "DRAFT"
            }
            onClick={() => createKeysAndScore(true)}
          >
            Revise Key & Rescore
          </button>
        </section>

        <section className="card">
          <h3>Result Publication</h3>

          <label>Publication date and time</label>

          <input
            type="datetime-local"
            value={publishTime}
            onChange={(e) =>
              setPublishTime(e.target.value)
            }
          />

          <p className="muted">
            Leave blank to publish immediately.
          </p>

          <button
            disabled={busy || latest?.status !== "READY"}
            onClick={publishResult}
          >
            Schedule Publication
          </button>
        </section>

        <section className="card">
          <h3>Admit Card Verification</h3>

          <label>QR token</label>

          <input
            value={qrToken}
            onChange={(e) => setQrToken(e.target.value)}
          />

          <button
            disabled={busy || !qrToken.trim()}
            onClick={verifyQR}
          >
            Verify Admit Card
          </button>
        </section>

        <section className="card result-card">
          <h3>Result Revision History</h3>

          {revisions.length === 0 && (
            <p>No result revisions yet.</p>
          )}

          {revisions.map((revision) => (
            <div className="revision-row" key={revision.id}>
              <strong>Version {revision.version}</strong>
              <span>{revision.status}</span>

              <small>
                {revision.scheduledAt
                  ? new Date(
                      revision.scheduledAt
                    ).toLocaleString()
                  : "Not scheduled"}
              </small>
            </div>
          ))}
        </section>
      </div>
    </>
  );
}