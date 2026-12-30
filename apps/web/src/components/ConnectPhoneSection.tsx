import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { useAuth } from "../auth-context";
import { buildPairingPayload, isLoopbackAddress, normaliseServerUrl } from "../lib/pairing";

/** Black-on-white QR with a 4-module quiet zone, in both themes. */
export const PAIRING_QR_OPTIONS = {
  errorCorrectionLevel: "M" as const,
  margin: 4,
  width: 260,
  color: { dark: "#000000", light: "#ffffff" },
};

export function renderPairingQrDataUrl(payload: string): Promise<string> {
  return QRCode.toDataURL(payload, PAIRING_QR_OPTIONS);
}

type ServerAccess =
  "checking" | "open" | "needs-token" | "token-missing" | "token-rejected" | "error";

/** Docker web Settings: QR code for pairing the phone app with this server. */
export function ConnectPhoneSection() {
  const { token } = useAuth();
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const [loopbackOrigin] = useState(() => isLoopbackAddress(origin));
  const [address, setAddress] = useState(origin);
  const [access, setAccess] = useState<ServerAccess>("checking");
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setQrDataUrl(null);
    void (async () => {
      setAccess("checking");
      try {
        const check = await fetch("/api/export", { method: "HEAD" });
        if (cancelled) return;
        if (check.ok) {
          setAccess("open");
          return;
        }
        if (check.status !== 401 && check.status !== 403) {
          setAccess("error");
          return;
        }
        if (!token) {
          setAccess("token-missing");
          return;
        }
        const authed = await fetch("/api/export", {
          method: "HEAD",
          headers: { Authorization: `Bearer ${token}` },
        });
        if (cancelled) return;
        if (authed.ok) setAccess("needs-token");
        else if (authed.status === 401 || authed.status === 403) setAccess("token-rejected");
        else setAccess("error");
      } catch {
        if (!cancelled) setAccess("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  const finalUrl = normaliseServerUrl(address);
  const showQr = (access === "open" || access === "needs-token") && finalUrl !== null;

  useEffect(() => {
    let cancelled = false;
    setQrDataUrl(null);
    if (!showQr || !finalUrl) return;
    const payload = buildPairingPayload(finalUrl, access === "needs-token" ? token : "");
    void renderPairingQrDataUrl(payload)
      .then((dataUrl) => {
        if (!cancelled) setQrDataUrl(dataUrl);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [showQr, finalUrl, access, token]);

  return (
    <>
      <h2 className="section-label">Connect a phone</h2>
      <div className="settings-grid connect-phone">
        {loopbackOrigin && (
          <div className="field">
            <label htmlFor="connectPhoneAddress">Address for phones</label>
            <input
              id="connectPhoneAddress"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              placeholder="http://192.168.1.20:8080"
            />
            {isLoopbackAddress(address) && (
              <p className="hint">
                This address only works on this computer. Enter the server&rsquo;s network address
                so a phone on the same Wi-Fi can reach it.
              </p>
            )}
          </div>
        )}

        {access === "checking" && <p className="meta">Checking the server…</p>}
        {access === "token-missing" && (
          <p className="meta">
            This server asks for a password. Save your server password in the General tab first,
            then come back to connect a phone.
          </p>
        )}
        {access === "token-rejected" && (
          <p className="meta">
            Your saved server password wasn&rsquo;t accepted. Save the right password in the General
            tab and try again.
          </p>
        )}
        {access === "error" && (
          <p className="meta">Couldn&rsquo;t check this server. Reload Settings and try again.</p>
        )}

        {showQr && finalUrl && (
          <>
            {qrDataUrl && (
              <div className="connect-phone-qr">
                <img src={qrDataUrl} alt="QR code to connect a phone" width={260} height={260} />
              </div>
            )}
            <p className="meta">
              Server address: <span className="connect-phone-address">{finalUrl}</span>
            </p>
            <p className="hint">
              In the LadleLink phone app, choose <strong>My server</strong>, then{" "}
              <strong>Scan QR code</strong>. The phone and this server need to be on the same
              network.
            </p>
            {access === "needs-token" && (
              <p className="meta">The QR includes this browser&rsquo;s saved server password.</p>
            )}
          </>
        )}
        {access !== "checking" &&
          access !== "token-missing" &&
          access !== "token-rejected" &&
          access !== "error" &&
          !finalUrl &&
          (loopbackOrigin ? (
            <p className="meta">Enter a server address starting with http:// or https://.</p>
          ) : (
            <p className="meta">This address can&rsquo;t be used for pairing.</p>
          ))}
      </div>
    </>
  );
}
