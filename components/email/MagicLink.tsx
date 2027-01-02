import { event } from "@/constants";

export interface MagicLinkStrings {
  header: string;
  heading: string;
  intro: string;
  button: string;
  pinIntro: string;
  expiry: string;
  generatedAt: string;
  ignoreNotice: string;
  copyright: string;
}

export default function MagicLink({
  email,
  otp,
  strings,
}: {
  email: string;
  otp: string;
  strings: MagicLinkStrings;
}) {
  return (
    <div className="container">
      <div className="header">{strings.header}</div>
      <div className="content">
        <h1>{strings.heading}</h1>
        <p>{strings.intro}</p>
        <a
          href={`${process.env.BETTER_AUTH_URL}/signin/verify?email=${encodeURIComponent(email)}&otp=${otp}`}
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
          {strings.button}
        </a>
        <p>
          {strings.pinIntro} <strong>{otp}</strong>
        </p>
        <p>{strings.expiry}</p>
        <p>{strings.generatedAt}</p>
        <p>
          {strings.ignoreNotice}{" "}
          <a
            href={`mailto:${event.supportEmail}`}
            style={{ color: "#1a73e8", textDecoration: "none" }}>
            {event.supportEmail}
          </a>
        </p>
      </div>
      <div className="footer">
        <p>{strings.copyright}</p>
      </div>
    </div>
  );
}
