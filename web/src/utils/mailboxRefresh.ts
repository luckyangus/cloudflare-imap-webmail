export interface MailboxSnapshot {
  topUid: number | undefined;
  total: number;
}

export function compareMailboxSnapshots(previous: MailboxSnapshot | undefined, current: MailboxSnapshot): {
  changed: boolean;
  newCount: number;
} {
  if (!previous) return { changed: false, newCount: 0 };
  const newerTop = current.topUid !== undefined &&
    (previous.topUid === undefined || current.topUid > previous.topUid);
  const hasNewMail = newerTop || current.total > previous.total;
  return {
    changed: current.topUid !== previous.topUid || current.total !== previous.total,
    newCount: hasNewMail ? Math.max(1, current.total - previous.total) : 0,
  };
}
