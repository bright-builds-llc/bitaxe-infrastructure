// CPU counters cover the host, I/O byte counters cover the Core process.
// Comparisons require one uninterrupted profile and increasing counters.
export function measureInterval(start, end) {
    const seconds = end.observedAt - start.observedAt;
    const a = start.performance;
    const b = end.performance;
    if (
        !a ||
        !b ||
        start.stopAt !== end.stopAt ||
        a.cacheMiB !== b.cacheMiB ||
        seconds <= 0 ||
        end.receivedBytes < start.receivedBytes ||
        end.sentBytes < start.sentBytes ||
        end.blocks < start.blocks
    )
        return;
    const ticks = b.cpuTicks - a.cpuTicks;
    const busy = b.busyTicks - a.busyTicks;
    const waiting = b.waitTicks - a.waitTicks;
    const read = b.readBytes - a.readBytes;
    const written = b.writeBytes - a.writeBytes;
    if (
        ![ticks, busy, waiting, read, written].every((x) => Number.isSafeInteger(x) && x >= 0) ||
        !ticks ||
        busy + waiting > ticks
    )
        return;
    const rate = (bytes) => bytes / seconds / 1048576;
    return {
        seconds,
        cpuBusyPct: (busy * 100) / ticks,
        ioWaitPct: (waiting * 100) / ticks,
        coreReadMiBps: rate(read),
        coreWriteMiBps: rate(written),
        receivedMiBps: rate(end.receivedBytes - start.receivedBytes),
        sentMiBps: rate(end.sentBytes - start.sentBytes),
        blocksPerHour: ((end.blocks - start.blocks) * 3600) / seconds,
        progressPointsPerHour: ((end.progress - start.progress) * 360000) / seconds,
    };
}
