/** Project completion from measured verification work, without using heights as a proxy. */
export function estimate(node, history) {
    const { observedAt: now, stopAt, progress } = node;
    const secondsLeft = stopAt - now;
    const points = history.filter(
        ([time, fraction, deadline]) =>
            Number.isSafeInteger(time) &&
            time < now &&
            now - time <= 4200 &&
            Number.isFinite(fraction) &&
            fraction >= 0 &&
            fraction <= 1 &&
            Number.isSafeInteger(deadline) &&
            Math.abs(deadline - stopAt) <= 2,
    );
    const summary = {
        secondsLeft,
        requiredPercentagePointsPerHour: ((1 - progress) * 360000) / secondsLeft,
    };
    const warnings = [];
    const windows = [];
    const latest = points.at(-1);
    if (!latest || now - latest[0] > 660) warnings.push("monitor history stale or missing");
    if (!node.outbound) warnings.push("no peers");
    if (node.freeMiB < 16384) warnings.push("low disk space");
    if (!node.initialDownload || progress >= 1)
        warnings.push("verify tip before declaring completion");
    if (
        points.some(
            ([time, fraction], i) =>
                fraction > progress ||
                (i > 0 && (time <= points[i - 1][0] || fraction < points[i - 1][1])),
        )
    )
        warnings.push("non-monotonic history");
    if (warnings.length) return { ...summary, warnings, windows };
    const recent = points.filter(([t]) => now - t >= 600);
    if (recent.length && progress === recent.at(-1)[1])
        return { ...summary, warnings: ["no measured progress in at least ten minutes"], windows };
    for (const target of [1200, 3600]) {
        const candidates = points.filter(([time]) => Math.abs(now - time - target) <= target / 4);
        const base = candidates.sort(
            ([a], [b]) => Math.abs(now - a - target) - Math.abs(now - b - target),
        )[0];
        if (!base) continue;
        const span = now - base[0],
            rate = (progress - base[1]) / span;
        if (rate <= 0) continue;
        const eta = now + Math.ceil((1 - progress) / rate);
        if (!Number.isSafeInteger(eta) || eta > 8640000000000) continue;
        windows.push({
            spanSeconds: span,
            percentagePointsPerHour: rate * 360000,
            projectedFinishUtc: new Date(eta * 1000).toISOString(),
            marginSeconds: stopAt - eta,
        });
    }
    if (!windows.length) warnings.push("insufficient recent progress for an ETA");
    if (points.some(([time], i) => i > 0 && time - points[i - 1][0] > 480))
        warnings.push("gap in observer samples");
    return { ...summary, warnings, windows };
}
