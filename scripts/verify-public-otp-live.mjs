const targetBase = String(process.argv[2] || 'https://muncomputer.org').trim().replace(/\/+$/, '');
const LEGACY_REGEX = /select.*service.*(?:before|for).*otp/i;

async function fetchJson(url, init = {}) {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // non-JSON response
  }
  return { status: res.status, text, json };
}

async function run() {
  const checks = [];

  // 1. Config contract check
  const cfg = await fetchJson(`${targetBase}/api/public/appointments/config`);
  if (cfg.status !== 200 || !cfg.json?.success) {
    throw new Error(`GET /config failed: HTTP ${cfg.status} ${cfg.text.slice(0, 180)}`);
  }
  const contract = cfg.json?.data?.otpContract;
  if (contract && contract.requiresServiceBeforeOtp !== false) {
    throw new Error(`GET /config reports requiresServiceBeforeOtp=${String(contract.requiresServiceBeforeOtp)}`);
  }
  checks.push(
    contract?.requiresServiceBeforeOtp === false
      ? `PASS config (${contract.version}, requiresServiceBeforeOtp=false)`
      : 'WARN config reachable (200) but missing otpContract metadata (older build)'
  );

  // 2. OTP send invalid-session probe (never triggers SMS)
  const badSession = await fetchJson(`${targetBase}/api/public/appointments/otp/send`, {
    method: 'POST',
    body: JSON.stringify({ mobile: '8101352105', bookingSessionId: 'probe' }),
  });
  if (LEGACY_REGEX.test(badSession.text)) {
    throw new Error(
      `STALE BACKEND DETECTED on POST /otp/send: ${badSession.json?.message || badSession.text.slice(0, 200)}`
    );
  }
  if (badSession.status === 404) {
    throw new Error(`POST /otp/send returned 404: ${badSession.text.slice(0, 180)}`);
  }
  checks.push(
    `PASS otp/send invalid-session probe (HTTP ${badSession.status}, code=${badSession.json?.error?.code || 'N/A'})`
  );

  // 3. OTP send invalid-mobile probe (never triggers SMS)
  const badMob = await fetchJson(`${targetBase}/api/public/appointments/otp/send`, {
    method: 'POST',
    body: JSON.stringify({ mobile: '12345', bookingSessionId: 'verify_contract_1234' }),
  });
  if (LEGACY_REGEX.test(badMob.text)) {
    throw new Error(
      `STALE BACKEND DETECTED on POST /otp/send: ${badMob.json?.message || badMob.text.slice(0, 200)}`
    );
  }
  if (badMob.status === 404) {
    throw new Error(`POST /otp/send (invalid mobile) returned 404`);
  }
  checks.push(
    `PASS otp/send invalid-mobile probe (HTTP ${badMob.status}, code=${badMob.json?.error?.code || 'N/A'})`
  );

  // 4. OTP verify probe
  const badVerify = await fetchJson(`${targetBase}/api/public/appointments/otp/verify`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
  if (badVerify.status === 404) {
    throw new Error(`POST /otp/verify returned 404`);
  }
  checks.push(
    `PASS otp/verify route reachable (HTTP ${badVerify.status}, code=${badVerify.json?.error?.code || 'N/A'})`
  );

  console.log(`Target: ${targetBase}`);
  for (const line of checks) console.log(`  ${line}`);
  if (!contract || contract.requiresServiceBeforeOtp !== false) {
    process.exitCode = 1;
    console.error('Result: FAIL (backend missing otpContract metadata; redeploy latest bundle).');
  } else {
    console.log('Result: PASS (5-step OTP-first contract verified live).');
  }
}

run().catch((err) => {
  console.error(`Target: ${targetBase}`);
  console.error(`Result: FAIL — ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
