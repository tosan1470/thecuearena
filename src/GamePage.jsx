import PoolGame from "./PoolGame";
import OnlinePractice from "./OnlinePractice";
import { useSearchParams } from "react-router-dom";

export default function GamePage() {
  const [params] = useSearchParams();
  if (import.meta.env.DEV && (params.get("online") === "1" || params.has("room"))) return <OnlinePractice />;
  return (
    <div
      style={{
        minHeight: "100vh",
        background: "#0f172a",
        padding: "20px",
      }}
    >
      <h1 style={{ color: "white", textAlign: "center" }}>
        Pool Game
      </h1>

      {import.meta.env.DEV && <div style={{ textAlign: "center", margin: "0 0 8px" }}><a href="/game?online=1" style={{ color: "#e8c97a", fontWeight: 700 }}>Free multiplayer practice</a></div>}
      <PoolGame />
    </div>
  );
}