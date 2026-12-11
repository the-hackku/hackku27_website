"use client";

import { format } from "date-fns";
import { ScrollTextIcon, SearchIcon } from "lucide-react";
import { useDeferredValue, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { JudgingAdminDashboardData } from "@/types/components/admin/judgingAdmin";

interface AuditLogsTabProps {
  logs: JudgingAdminDashboardData["auditLogs"];
}

export function AuditLogsTab({ logs }: AuditLogsTabProps) {
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);

  const filteredLogs = useMemo(() => {
    const normalizedSearch = deferredSearch.trim().toLowerCase();
    if (normalizedSearch.length === 0) {
      return logs;
    }
    return logs.filter(
      (log) =>
        log.action.toLowerCase().includes(normalizedSearch) ||
        log.summary.toLowerCase().includes(normalizedSearch) ||
        log.actorName.toLowerCase().includes(normalizedSearch) ||
        (log.actorEmail?.toLowerCase().includes(normalizedSearch) ?? false) ||
        (log.targetType?.toLowerCase().includes(normalizedSearch) ?? false) ||
        (log.targetId?.toLowerCase().includes(normalizedSearch) ?? false),
    );
  }, [logs, deferredSearch]);

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-col gap-1">
            <CardTitle className="flex items-center gap-2">
              <ScrollTextIcon className="size-5 text-muted-foreground" />
              Judging Audit Logs ({filteredLogs.length})
            </CardTitle>
            <CardDescription>
              Recent judging actions performed by organizers and judges.
            </CardDescription>
          </div>
          <div className="relative">
            <SearchIcon className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search action, actor, summary..."
              className="w-full pl-8 sm:w-64"
            />
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {filteredLogs.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            No judging audit logs recorded yet.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Time</TableHead>
                <TableHead>Actor</TableHead>
                <TableHead>Action</TableHead>
                <TableHead>Summary</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredLogs.map((log) => (
                <TableRow
                  key={log.id}
                  className="[content-visibility:auto] [contain-intrinsic-size:auto_52px]">
                  <TableCell className="whitespace-nowrap font-mono text-xs text-muted-foreground tabular-nums">
                    {format(new Date(log.createdAt), "MMM d, pp")}
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-col">
                      <span className="text-sm font-medium">
                        {log.actorName}
                      </span>
                      {log.actorEmail ? (
                        <span className="text-xs text-muted-foreground">
                          {log.actorEmail}
                        </span>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline" className="font-mono text-xs">
                      {log.action}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-sm">{log.summary}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
