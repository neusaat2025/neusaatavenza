"use client";
import Link from "next/link";
import { ShoppingBag } from "lucide-react";
import { usePermStore } from "@/stores/permStore";
import { Button } from "@/components/ui/Button";

export function QuickCustomerOrder({ type = "doctor", id, name }: { type?: string; id: string; name: string }) {
  const canWrite = usePermStore(s => s.can("secondary_orders", "write"));
  if (!canWrite || !id || !["doctor", "chemist", "farm"].includes(type)) return null;
  const query = new URLSearchParams({ create: "1", customerType: type, customerId: id, customerName: name });
  return <Link href={`/secondary-orders?${query}`}><Button variant="secondary"><ShoppingBag size={14} /> Quick order</Button></Link>;
}
