import assert from 'node:assert/strict';

export async function completeAttendance(baseUrl, classId, tutorToken, learnerToken) {
  const call = async (path, token, body) => {
    const response = await fetch(`${baseUrl}/api${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const result = await response.json();
    assert.ok(response.ok, `${path}: ${JSON.stringify(result)}`);
    return result;
  };
  const data = await call(`/classes/${classId}/attendance`, tutorToken);
  for (const session of data.sessions) {
    const startsAt = Date.now() - (data.sessions.length - session.number + 1) * 3_600_000 - 3_600_000;
    const path = `/classes/${classId}/sessions/${encodeURIComponent(session.id)}`;
    const proposal = await call(`${path}/schedule`, tutorToken, { startsAt, endsAt: startsAt + 1_800_000, mode: 'online' });
    await call(`${path}/schedule-response`, learnerToken, { accepted: true, proposalId: proposal.proposalId });
    await call(`${path}/attest`, tutorToken, { outcome: 'completed', version: session.version + 1 });
    await call(`${path}/attest`, learnerToken, { outcome: 'completed', version: session.version + 1 });
  }
}
