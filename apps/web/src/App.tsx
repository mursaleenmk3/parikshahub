import { useState } from "react";
import CandidatePortal from "./CandidatePortal";
import AdminPortal from "./AdminPortal";

export default function App() {
  const [portal, setPortal] = useState<
    "candidate" | "admin"
  >("candidate");

  return (
    <>
      <header className="header">
        <h1>ParikshaHub</h1>
        <span>Examination Management Platform</span>

        <nav className="nav">
          <button
            onClick={() => setPortal("candidate")}
            className={
              portal === "candidate"
                ? ""
                : "secondary"
            }
          >
            Candidate Portal
          </button>

          <button
            onClick={() => setPortal("admin")}
            className={
              portal === "admin"
                ? ""
                : "secondary"
            }
          >
            Admin Portal
          </button>
        </nav>
      </header>

      <main className="container">
        {portal === "candidate"
          ? <CandidatePortal />
          : <AdminPortal />}
      </main>
    </>
  );
}