"use client";

import { useState } from "react";
import { API_BASE_URL } from "@/lib/apiClient";

const API_BASE = API_BASE_URL;

interface DoctorMe {
  id: string;
  name: string;
  specialty: string;
  hospital: string | null;
  city: string;
  tier: string;
}

interface PortalVisit {
  id: string;
  scheduledAt: string;
  completedAt: string | null;
  status: string;
  rep: { name: string };
}

export default function DoctorPortalPage() {
  const [token, setToken] = useState("");
  const [jwt, setJwt] = useState<string | null>(null);
  const [me, setMe] = useState<DoctorMe | null>(null);
  const [visits, setVisits] = useState<PortalVisit[]>([]);
  const [error, setError] = useState<string | null>(null);

  async function exchange() {
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/doctor-portal/exchange`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      if (!res.ok) {
        setError("Invalid or expired link");
        return;
      }
      const data = (await res.json()) as { jwt: string };
      setJwt(data.jwt);
      const [mr, vr] = await Promise.all([
        fetch(`${API_BASE}/doctor-portal/me`, { headers: { Authorization: `Bearer ${data.jwt}` } }),
        fetch(`${API_BASE}/doctor-portal/visits`, { headers: { Authorization: `Bearer ${data.jwt}` } }),
      ]);
      setMe(await mr.json());
      setVisits(await vr.json());
    } catch (e) {
      setError("Could not connect");
    }
  }

  if (!jwt) {
    return (
      <div style={{ maxWidth: 420, margin: "80px auto", padding: 24 }}>
        <h1 style={{ fontSize: 22, fontWeight: 600, marginBottom: 16 }}>Doctor Portal</h1>
        <p style={{ fontSize: 13, color: "var(--pr-text-muted)", marginBottom: 16 }}>
          Paste the access token from your invitation link.
        </p>
        <input
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="Access token"
          style={{ width: "100%", padding: 10, border: "1px solid var(--pr-border)", borderRadius: 6, background: "var(--pr-surface)", color: "var(--pr-text-primary)" }}
        />
        <button
          onClick={exchange}
          style={{
            marginTop: 12,
            padding: "10px 16px",
            background: "var(--pr-brand-500)",
            color: "var(--pr-on-brand-500)",
            border: 0,
            borderRadius: 6,
            cursor: "pointer",
          }}
        >
          Sign in
        </button>
        {error && <div style={{ color: "var(--pr-danger)", marginTop: 12 }}>{error}</div>}
      </div>
    );
  }

  return (
    <div style={{ maxWidth: 720, margin: "40px auto", padding: 24 }}>
      <h1 style={{ fontSize: 24, fontWeight: 600 }}>Welcome, Dr {me?.name}</h1>
      <p style={{ color: "var(--pr-text-muted)", fontSize: 13 }}>
        {me?.specialty}
        {me?.hospital ? ` - ${me.hospital}` : ""}, {me?.city}
      </p>
      <h2 style={{ fontSize: 16, fontWeight: 600, marginTop: 32 }}>Recent visits</h2>
      <div style={{ maxHeight: "min(680px, calc(100vh - 180px))", overflow: "auto" }}>
        <table style={{ width: "100%", marginTop: 12, borderCollapse: "collapse" }}>
          <thead>
            <tr style={{ borderBottom: "1px solid var(--pr-border)", textAlign: "left", fontSize: 12 }}>
              <th style={{ padding: 8, position: "sticky", top: 0, zIndex: 1, background: "var(--pr-surface)" }}>Date</th>
              <th style={{ padding: 8, position: "sticky", top: 0, zIndex: 1, background: "var(--pr-surface)" }}>Rep</th>
              <th style={{ padding: 8, position: "sticky", top: 0, zIndex: 1, background: "var(--pr-surface)" }}>Status</th>
            </tr>
          </thead>
          <tbody>
            {visits.map((v) => (
              <tr key={v.id} style={{ borderBottom: "1px solid var(--pr-border)", fontSize: 13 }}>
                <td style={{ padding: 8 }}>{new Date(v.scheduledAt).toLocaleDateString()}</td>
                <td style={{ padding: 8 }}>{v.rep.name}</td>
                <td style={{ padding: 8 }}>{v.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
