// Pre-provisioning hook for AWS IoT Fleet Provisioning — DEV VARIANT.
//
// PRODUCTION VARIANT (preprovision-hook/index.js) calls the backend
// POST /api/v1/devices/provision to allocate a sequential PI-##### and insert
// the devices row. That requires a publicly reachable backend URL — which is
// impossible for local dev (Lambda runs in AWS, your backend runs on localhost).
//
// THIS VARIANT removes that dependency entirely:
//   - It derives the device code directly from the Pi's hardware serial number.
//   - It calls no external URL.
//   - The device row is auto-created by iotSubscriber.js when the Pi first comes
//     online (AUTO_REGISTER_DEVICES=true in server/.env).
//
// Device code format:
//   PI-<last 5 alphanumeric characters of the serial, uppercase>
//   e.g. serial "10000000a7c8d2f1" → "PI-D2F11" (fictional example)
//   e.g. mac-based fallback "mac-aabbccdd1122" → "PI-D1122"
//
// Idempotent: same hardware → same serial → same code. A re-flashed Pi never
// spawns a duplicate device (its code doesn't change, and the iotSubscriber
// only INSERTs if the device_code is not already in the DB).
//
// Env vars: NONE required. This Lambda is fully standalone.

exports.handler = async (event) => {
  const serial = event?.parameters?.SerialNumber;

  if (!serial) {
    console.error('No SerialNumber in provisioning parameters — denying.');
    return { allowProvisioning: false };
  }

  // Strip any characters that aren't alphanumeric (some boards include colons
  // or dashes in the serial), grab the last 5, uppercase, left-pad with '0'
  // so the code is always exactly PI-XXXXX.
  const suffix = serial
    .replace(/[^a-zA-Z0-9]/g, '')
    .slice(-5)
    .toUpperCase()
    .padStart(5, '0');

  const device_code = `PI-${suffix}`;

  console.log(`Provisioning serial=${serial} -> device_code=${device_code}`);
  return {
    allowProvisioning: true,
    parameterOverrides: { DeviceCode: device_code },
  };
};
