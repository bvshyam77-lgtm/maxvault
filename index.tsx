import { createFileRoute } from "@tanstack/react-router";
import { Toaster } from "sonner";
import { DriveApp } from "@/components/vault/drive-app";

export const Route = createFileRoute("/")({ component: Home });

function Home() {
  return (
    <>
      <DriveApp />
      <Toaster
        theme="dark"
        position="top-center"
        toastOptions={{
          style: {
            background: "var(--color-deep)",
            color: "var(--color-fg)",
            border: "1px solid var(--color-line)",
            fontFamily: "var(--font-sans)",
          },
        }}
      />
    </>
  );
}
