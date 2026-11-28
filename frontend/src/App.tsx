// Hash routing (#/…) — SPA fallback இல்லாமலும் வேலை செய்யும்.
import { useEffect, useState } from "react";
import { AdminPage, DiagnosticsPage, EventPage, EventsPage, HoldPage } from "./pages";

function useRoute() {
  const read = () => window.location.hash.replace(/^#/, "") || "/";
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const onChange = () => {
      setRoute(read());
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

const NAV = [
  ["#/", "Events"],
  ["#/admin", "Admin"],
  ["#/diagnostics", "Diagnostics"],
] as const;

export function App() {
  const route = useRoute();
  const eventMatch = route.match(/^\/events\/([a-z0-9-]{1,80})$/);
  const holdMatch = route.match(/^\/holds\/([0-9a-f-]{36})$/);

  let page;
  if (eventMatch) page = <EventPage id={eventMatch[1]!} />;
  else if (holdMatch) page = <HoldPage id={holdMatch[1]!} />;
  else if (route === "/admin") page = <AdminPage />;
  else if (route === "/diagnostics") page = <DiagnosticsPage />;
  else page = <EventsPage />;

  return (
    <>
      <header className="topbar">
        <a className="brand" href="#/">
          Seat Booking
        </a>
        <nav className="nav">
          {NAV.map(([href, label]) => (
            <a key={href} href={href} className={`#${route}` === href ? "active" : undefined}>
              {label}
            </a>
          ))}
        </nav>
      </header>
      <main className="container">{page}</main>
      <footer className="footer">Demo booking site for platform testing — payments are simulated.</footer>
    </>
  );
}
