import { DestinationEditor } from "@/components/catalog/DestinationEditor";

export default function ManageDestinationsPage() {
  return (
    <main className="mx-auto max-w-6xl px-5 py-10">
      <h1 className="mb-6 text-3xl font-bold tracking-tight">Destination editor</h1>
      <DestinationEditor />
    </main>
  );
}
