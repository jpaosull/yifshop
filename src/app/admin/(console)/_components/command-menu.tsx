"use client";
// The search box in the top bar: a command palette (Cmd/Ctrl+K) that jumps to an admin section, or searches
// the orders list for whatever was typed (an order number or an email).
import { ArrowRightIcon, SearchIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Kbd } from "@/components/ui/kbd";

export function CommandMenu({ sections }: { sections: { href: string; title: string; hint?: string }[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const canSearchOrders = sections.some((s) => s.href === "/admin/orders");

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const go = (href: string) => {
    setOpen(false);
    setQuery("");
    router.push(href);
  };
  const q = query.trim();

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex h-8 w-full max-w-md items-center gap-2 rounded-lg bg-topbar-muted px-3 text-sm text-topbar-muted-foreground transition-colors hover:text-topbar-foreground"
      >
        <SearchIcon className="size-4 shrink-0" aria-hidden />
        <span className="flex-1 truncate text-left">Search</span>
        <Kbd className="hidden sm:inline-flex">⌘K</Kbd>
      </button>
      <CommandDialog
        open={open}
        onOpenChange={setOpen}
        title="Search the admin"
        description="Jump to a section, or search orders by number or email."
      >
        <Command>
          <CommandInput placeholder="Search sections or orders…" value={query} onValueChange={setQuery} />
          <CommandList>
            <CommandEmpty>Nothing matches.</CommandEmpty>
            {canSearchOrders && q ? (
              <CommandGroup heading="Orders">
                <CommandItem
                  forceMount
                  value={`search-orders ${q}`}
                  onSelect={() => go(`/admin/orders?q=${encodeURIComponent(q)}`)}
                >
                  <SearchIcon />
                  <span className="truncate">Search orders for “{q}”</span>
                </CommandItem>
              </CommandGroup>
            ) : null}
            <CommandGroup heading="Go to">
              {sections.map((s) => (
                <CommandItem key={s.href} value={`${s.title} ${s.hint ?? ""}`} onSelect={() => go(s.href)}>
                  <ArrowRightIcon />
                  {s.title}
                  {s.hint ? <span className="ml-auto text-xs text-muted-foreground">{s.hint}</span> : null}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </CommandDialog>
    </>
  );
}
