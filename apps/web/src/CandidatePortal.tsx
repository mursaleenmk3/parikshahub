import {
  useState,
  useEffect,
  useCallback,
  type FormEvent,
} from "react";

import { api } from "./api";

const EXAM_ID = "EXAM-2026";

const districts = [
  "Vijayapura",
  "Bagalkot",
  "Kalaburagi",
];

type Application = {
  id: string;
  examId: string;
  feePaise: number;
  feeWaived: boolean;
  eligibleAt: string | null;
  payment: { status: string } | null;
};

type LogisticsRecord = {
  id: string;
  allocation: {
    seat: {
      seatNumber: number;
      centreShift: {
        shiftNumber: number;
        startsAt: string;
        centre: {
          name: string;
          district: string;
        };
      };
    };
  } | null;
  admitCards: {
    status: string;
    revokedAt: string | null;
  }[];
};

type Result = {
  message?: string;
  currentRawMarks?: number;
  currentNormalized?: number;
  previousRawMarks?: number | null;
  meritRank?: number;
  revisionVersion?: number;
  changedQuestions?: {
    questionNumber: number;
    previousMarks: number;
    currentMarks: number;
    difference: number;
  }[];
};

export default function CandidatePortal() {
  const [token, setToken] = useState(
    sessionStorage.getItem("candidateToken") ?? ""
  );

  const [mode, setMode] = useState<"login" | "register">(
    "login"
  );

  const [form, setForm] = useState({
    name: "",
    email: "",
    password: "",
    phone: "",
    dateOfBirth: "",
  });

  const [applications, setApplications] = useState<Application[]>([]);

  const [logistics, setLogistics] = useState<LogisticsRecord[]>([]);

  const [preferences, setPreferences] = useState([...districts]);

  const [groundFloor, setGroundFloor] = useState(false);
  const [scribe, setScribe] = useState(false);

  const [result, setResult] = useState<Result | null>(null);

  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const application = applications.find(
    (item) => item.examId === EXAM_ID
  );

  const record = logistics.find(
    (item) => item.id === application?.id
  );

  const refresh = useCallback(async () => {
    if (!token) return;

    const [appResponse, logisticsResponse] =
      await Promise.allSettled([
        api<Application[]>(
          "application",
          "/applications",
          { token }
        ),

        api<LogisticsRecord[]>(
          "logistics",
          "/candidate/allocations",
          { token }
        ),
      ]);

    if (appResponse.status === "fulfilled") {
      setApplications(appResponse.value);
    }

    if (logisticsResponse.status === "fulfilled") {
      setLogistics(logisticsResponse.value);
    }
  }, [token]);

  useEffect(() => {
    if (!token) return;

    void refresh();

    const timer = setInterval(() => {
      void refresh();
    }, 3000);

    return () => clearInterval(timer);
  }, [token, refresh]);

  async function execute(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setMessage("");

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

  function handleAuth(event: FormEvent) {
    event.preventDefault();

    void execute(async () => {
      if (mode === "register") {
        await api("application", "/auth/register", {
          method: "POST",
          body: JSON.stringify(form),
        });

        setMode("login");
        setMessage("Registration successful. Please sign in.");
      } else {
        const response = await api<{
          token?: string;
          accessToken?: string;
        }>("application", "/auth/login", {
          method: "POST",
          body: JSON.stringify({
            email: form.email,
            password: form.password,
          }),
        });

        const accessToken =
          response.token ?? response.accessToken;

        if (!accessToken) {
          throw new Error("Login token missing");
        }

        sessionStorage.setItem(
          "candidateToken",
          accessToken
        );

        setToken(accessToken);
      }
    });
  }

  function submitApplication(event: FormEvent) {
    event.preventDefault();

    void execute(async () => {
      if (new Set(preferences).size !== 3) {
        throw new Error("Choose three different districts");
      }

      await api("application", "/applications", {
        method: "POST",
        token,

        body: JSON.stringify({
          examId: EXAM_ID,
          districtPreferences: preferences,
          requiresGroundFloor: groundFloor,
          requiresScribe: scribe,
        }),
      });

      setMessage("Application submitted successfully.");

      await refresh();
    });
  }

  function payFee(reconcile = false) {
    if (!application) return;

    void execute(async () => {
      const response = await api<{
        message?: string;
        status?: string;
      }>(
        "application",
        `/payments/${application.id}/${reconcile ? "reconcile" : "pay"}`,
        {
          method: "POST",
          token,
        }
      );

      setMessage(
        response.message ??
        `Payment status: ${response.status}`
      );

      await refresh();
    });
  }

  function downloadCard() {
    if (!application) return;

    void execute(async () => {
      const response = await fetch(
        `/api/logistics/candidate/admit-cards/${application.id}/download`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        }
      );

      if (!response.ok) {
        throw new Error("Admit card unavailable");
      }

      const url = URL.createObjectURL(
        await response.blob()
      );

      const link = document.createElement("a");

      link.href = url;
      link.download = "admit-card.pdf";
      link.click();

      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }

  function checkResult() {
    if (!application) return;

    void execute(async () => {
      const response = await api<Result>(
        "evaluation",
        `/candidate/results/${application.id}`,
        { token }
      );

      setResult(response);
    });
  }

  function logout() {
    sessionStorage.removeItem("candidateToken");

    setToken("");
    setApplications([]);
    setLogistics([]);
    setResult(null);
    setMessage("");
    setError("");
  }

  const feedback = (
    <>
      {error && <p className="error">{error}</p>}
      {message && <p className="success">{message}</p>}
    </>
  );

  if (!token) {
    return (
      <section className="card auth-card">
        <h2>
          {mode === "login" ? "Candidate Login" : "Registration"}
        </h2>

        <form onSubmit={handleAuth}>
          {mode === "register" && (
            <>
              <label>Full name</label>
              <input
                required
                value={form.name}
                onChange={(e) =>
                  setForm({ ...form, name: e.target.value })
                }
              />

              <label>Phone number</label>
              <input
                required
                type="tel"
                value={form.phone}
                onChange={(e) =>
                  setForm({ ...form, phone: e.target.value })
                }
              />

              <label>Date of birth</label>
              <input
                required
                type="date"
                value={form.dateOfBirth}
                onChange={(e) =>
                  setForm({
                    ...form,
                    dateOfBirth: e.target.value,
                  })
                }
              />
            </>
          )}

          <label>Email</label>
          <input
            required
            type="email"
            value={form.email}
            onChange={(e) =>
              setForm({ ...form, email: e.target.value })
            }
          />

          <label>Password</label>
          <input
            required
            type="password"
            minLength={8}
            value={form.password}
            onChange={(e) =>
              setForm({ ...form, password: e.target.value })
            }
          />

          <button disabled={busy}>
            {busy
              ? "Please wait..."
              : mode === "login"
                ? "Sign in"
                : "Register"}
          </button>
        </form>

        <button
          className="secondary"
          onClick={() =>
            setMode(mode === "login" ? "register" : "login")
          }
        >
          {mode === "login"
            ? "Create candidate account"
            : "Back to login"}
        </button>

        {feedback}
      </section>
    );
  }

  return (
    <>
      <div className="toolbar">
        <div>
          <h2>Candidate Dashboard</h2>
          <p>{EXAM_ID}</p>
        </div>

        <button className="secondary" onClick={logout}>
          Logout
        </button>
      </div>

      {feedback}

      {!application ? (
        <section className="card">
          <h3>Exam Application</h3>

          <form onSubmit={submitApplication}>
            {preferences.map((district, index) => (
              <div key={index}>
                <label>District preference {index + 1}</label>

                <select
                  value={district}
                  onChange={(e) =>
                    setPreferences((old) =>
                      old.map((value, i) =>
                        i === index ? e.target.value : value
                      )
                    )
                  }
                >
                  {districts.map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
              </div>
            ))}

            <label className="checkbox">
              <input
                type="checkbox"
                checked={groundFloor}
                onChange={(e) =>
                  setGroundFloor(e.target.checked)
                }
              />
              Requires ground-floor seat
            </label>

            <label className="checkbox">
              <input
                type="checkbox"
                checked={scribe}
                onChange={(e) => setScribe(e.target.checked)}
              />
              Requires scribe
            </label>

            <button disabled={busy}>Submit Application</button>
          </form>
        </section>
      ) : (
        <div className="dashboard-grid">
          <section className="card">
            <h3>Application</h3>
            <span className="status">Submitted</span>
            <p className="muted">{application.id}</p>
          </section>

          <section className="card">
            <h3>Examination Fee</h3>
            <h2>₹{application.feePaise / 100}</h2>

            <p>
              {application.feeWaived
                ? "Fee waived"
                : application.payment?.status ?? "Not paid"}
            </p>

            {!application.feeWaived &&
              application.payment?.status !== "PAID" && (
                application.payment?.status === "UNKNOWN" ||
                application.payment?.status === "PENDING"
                  ? <button
                      disabled={busy}
                      onClick={() => payFee(true)}
                    >
                      Verify payment
                    </button>
                  : <button
                      disabled={busy}
                      onClick={() => payFee()}
                    >
                      Pay exam fee
                    </button>
              )}
          </section>

          <section className="card">
            <h3>Seat Allocation</h3>

            {record?.allocation ? (
              <>
                <h4>
                  {record.allocation.seat.centreShift.centre.name}
                </h4>

                <p>
                  Seat: {record.allocation.seat.seatNumber}
                </p>

                <p>
                  Shift: {record.allocation.seat.centreShift.shiftNumber}
                </p>

                <p>
                  {new Date(
                    record.allocation.seat.centreShift.startsAt
                  ).toLocaleString()}
                </p>
              </>
            ) : (
              <p>Awaiting allocation</p>
            )}
          </section>

          <section className="card">
            <h3>Admit Card</h3>

            <p>
              {record?.admitCards[0]?.status ??
                "Not generated"}
            </p>

            <button
              disabled={
                busy ||
                record?.admitCards[0]?.status !== "READY" ||
                Boolean(record?.admitCards[0]?.revokedAt)
              }
              onClick={downloadCard}
            >
              Download PDF
            </button>
          </section>

          <section className="card result-card">
            <h3>Examination Result</h3>

            <button
  disabled={busy || !record?.allocation}
  onClick={checkResult}
>
  Check Result
</button>

            {result?.message && <p>{result.message}</p>}

            {result?.meritRank !== undefined && (
              <>
                <div className="result-metrics">
                  <div>
                    <small>Raw marks</small>
                    <h2>{result.currentRawMarks}</h2>
                  </div>
                  <div>
                    <small>Normalized marks</small>
                    <h2>{result.currentNormalized}</h2>
                  </div>
                  <div>
                    <small>Merit rank</small>
                    <h2>{result.meritRank}</h2>
                  </div>
                </div>

                {result.changedQuestions?.map((question) => (
                  <p key={question.questionNumber}>
                    Question {question.questionNumber}:{" "}
                    {question.previousMarks} →{" "}
                    {question.currentMarks}
                  </p>
                ))}
              </>
            )}
          </section>
        </div>
      )}
    </>
  );
}