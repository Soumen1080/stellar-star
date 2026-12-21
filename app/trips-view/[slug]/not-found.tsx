import Link from "next/link";

export default function NotFound() {
  return (
    <main className="mx-auto max-w-xl space-y-4 px-5 py-24">
      <h1 className="text-3xl font-bold">Destination not found</h1>
      <p>Check the spelling of the address or search for another place.</p>
      <Link className="text-teal-800 underline" href="/trips-view">Destination library</Link>
    </main>
  );
}
