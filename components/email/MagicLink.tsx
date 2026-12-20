import { event } from "@/constants";

export default function MagicLink({
  email,
  otp,
  callbackURL,
}: {
  email: string;
  otp: string;
  callbackURL?: string;
}) {
  const verifyParams = new URLSearchParams({
    email,
    otp,
    ...(callbackURL ? { callbackURL } : {}),
  });

  return (
    <div className="container">
      <div className="header">Welcome to HackKU!</div>
      <div className="content">
        <h1>Sign in to HackKU</h1>
        <p>Access your HackKU account with the button below:</p>
        <a
          href={`${process.env.BETTER_AUTH_URL}/signin/verify?${verifyParams.toString()}`}
          className="button"
          style={{
            display: "inline-block",
            margin: "20px 0",
            padding: "12px 24px",
            fontSize: "16px",
            fontWeight: "bold",
            color: "#ffffff",
            background: "#1a73e8",
            textDecoration: "none",
            borderRadius: "5px",
            boxShadow: "0 2px 4px rgba(0, 0, 0, 0.1)",
          }}>
          Sign in
        </a>
        <p>
          If you wish to log in on a different device, you can use the following
          PIN code: <strong>{otp}</strong>
        </p>
        <p>
          This PIN code is valid for 10 minutes. If it expires, please request a
          new sign-in code.
        </p>
        <p>This request was generated at {new Date().toLocaleString()}.</p>
        <p>
          If you didn't request this, please ignore this email or reach out to
          us at
          <a
            href={`mailto:${event.supportEmail}`}
            style={{ color: "#1a73e8", textDecoration: "none" }}>
            {event.supportEmail}
          </a>
        </p>
      </div>
      <div className="footer">
        <p>© {new Date().getFullYear()} HackKU. All rights reserved.</p>
      </div>
    </div>
  );
}
