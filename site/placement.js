// Coordinates are relative to the usable remote-view overlay in CSS pixels.
// Persist the fraction of the available travel so each key stays fully on screen.
function range(outer, inner) {
    return Math.max(0, outer - inner);
}

function clamp(value, max) {
    return Math.max(0, Math.min(max, value));
}

export function normalizePlacement(rect, bounds) {
    const travelX = range(bounds.width, rect.width);
    const travelY = range(bounds.height, rect.height);
    return {
        x: travelX ? clamp(rect.x, travelX) / travelX : 0.5,
        y: travelY ? clamp(rect.y, travelY) / travelY : 0.5,
    };
}

export function projectPlacement(position, size, bounds) {
    return {
        x: clamp(position.x, 1) * range(bounds.width, size.width),
        y: clamp(position.y, 1) * range(bounds.height, size.height),
    };
}

function snapAxis(start, size, length, peers, axis, extent, threshold) {
    const travel = range(length, size);
    const proposed = clamp(start, travel);
    let result = {offset: proposed, guide: null, distance: Infinity};
    function tryLine(guide, anchor) {
        const candidate = guide - anchor;
        if (candidate < 0 || candidate > travel) return;
        const distance = Math.abs(candidate - proposed);
        if (distance <= threshold && distance < result.distance) {
            result = {offset: candidate, guide, distance};
        }
    }
    tryLine(0, 0);
    tryLine(length, size);
    tryLine(length / 2, size / 2);
    for (const peer of peers) {
        const leading = peer[axis];
        const trailing = leading + peer[extent];
        tryLine(leading, 0);
        tryLine(trailing, size);
        tryLine((leading + trailing) / 2, size / 2);
        tryLine(leading, size);
        tryLine(trailing, 0);
    }
    return result;
}

function intervalOverlap(aStart, aSize, bStart, bSize) {
    return Math.min(aStart + aSize, bStart + bSize) - Math.max(aStart, bStart);
}

function overlapsAnyRect(candidateRect, peers) {
    for (const p of peers) {
        const ox = intervalOverlap(candidateRect.x, candidateRect.width, p.x, p.width);
        const oy = intervalOverlap(candidateRect.y, candidateRect.height, p.y, p.height);
        if (ox > 0.5 && oy > 0.5) return true;
    }
    return false;
}

function snapEqualSpacingAxis(proposedStart, size, length, crossStart, crossSize, peers, axis, extent, crossAxis, crossExtent, threshold) {
    const travel = range(length, size);
    const proposed = clamp(proposedStart, travel);
    const bandPeers = peers
        .filter(peer => intervalOverlap(crossStart, crossSize, peer[crossAxis], peer[crossExtent]) > 0.5)
        .sort((a, b) => a[axis] - b[axis] || (a[axis] + a[extent]) - (b[axis] + b[extent]));

    if (bandPeers.length < 2) return null;

    let best = null;

    function consider(candidate, gap, spanA, spanB, peerA, peerB) {
        if (!Number.isFinite(candidate) || !Number.isFinite(gap) || gap < 1) return;
        if (candidate < -0.01 || candidate > travel + 0.01) return;
        const clamped = clamp(candidate, travel);
        const distance = Math.abs(clamped - proposed);
        if (distance > threshold) return;

        const candidateRect = axis === 'x'
            ? {x: clamped, y: crossStart, width: size, height: crossSize}
            : {x: crossStart, y: clamped, width: crossSize, height: size};
        if (overlapsAnyRect(candidateRect, peers)) return;

        const bandStart = Math.max(crossStart, peerA[crossAxis], peerB[crossAxis]);
        const bandEnd = Math.min(crossStart + crossSize, peerA[crossAxis] + peerA[crossExtent], peerB[crossAxis] + peerB[crossExtent]);
        if (bandEnd - bandStart <= 0.5) return;

        if (!best || distance < best.distance - 0.01) {
            best = {
                offset: clamped,
                distance,
                spacing: {
                    axis,
                    gap: Number(gap.toFixed(1)),
                    band: {
                        start: bandStart,
                        end: bandEnd,
                        center: (bandStart + bandEnd) / 2,
                    },
                    spans: [spanA, spanB],
                },
            };
        }
    }

    for (let i = 0; i < bandPeers.length; i++) {
        const a = bandPeers[i];
        const aEnd = a[axis] + a[extent];
        for (let j = i + 1; j < bandPeers.length; j++) {
            const b = bandPeers[j];
            if (b[axis] < aEnd + 1) continue;
            if (intervalOverlap(a[crossAxis], a[crossExtent], b[crossAxis], b[crossExtent]) <= 0.5) continue;

            // Only consider immediately adjacent pairs with no intervening key between a and b in this coaxial band.
            let intervening = false;
            for (let k = 0; k < bandPeers.length; k++) {
                if (k === i || k === j) continue;
                const mid = bandPeers[k];
                const midEnd = mid[axis] + mid[extent];
                if (mid[axis] < b[axis] - 0.5 && midEnd > aEnd + 0.5) {
                    if (intervalOverlap(mid[crossAxis], mid[crossExtent], a[crossAxis], a[crossExtent]) > 0.5 ||
                        intervalOverlap(mid[crossAxis], mid[crossExtent], b[crossAxis], b[crossExtent]) > 0.5) {
                        intervening = true;
                        break;
                    }
                }
            }
            if (intervening) continue;

            const gap = b[axis] - aEnd;
            const bEnd = b[axis] + b[extent];

            // 1) Third key after B: gap(B, D) === gap(A, B)
            const afterPos = bEnd + gap;
            consider(afterPos, gap, {from: aEnd, to: b[axis]}, {from: bEnd, to: afterPos}, a, b);

            // 2) Third key before A: gap(D, A) === gap(A, B)
            const beforePos = a[axis] - gap - size;
            consider(beforePos, gap, {from: beforePos + size, to: a[axis]}, {from: aEnd, to: b[axis]}, a, b);

            // 3) Third key equally spaced between A and B: gap(A, D) === gap(D, B)
            const midGap = (gap - size) / 2;
            if (midGap >= 1) {
                const betweenPos = aEnd + midGap;
                consider(betweenPos, midGap, {from: aEnd, to: betweenPos}, {from: betweenPos + size, to: b[axis]}, a, b);
            }
        }
    }

    return best;
}

function matchesGuide(offset, size, length, peers, axis, extent, tolerance = 0.5) {
    const anchors = [
        [0, 0],
        [length, size],
        [length / 2, size / 2],
    ];
    for (const [guide, anchor] of anchors) {
        if (Math.abs((guide - anchor) - offset) <= tolerance) return guide;
    }
    for (const peer of peers) {
        const leading = peer[axis];
        const trailing = leading + peer[extent];
        for (const [guide, anchor] of [
            [leading, 0],
            [trailing, size],
            [(leading + trailing) / 2, size / 2],
            [leading, size],
            [trailing, 0],
        ]) {
            if (Math.abs((guide - anchor) - offset) <= tolerance) return guide;
        }
    }
    return null;
}

export function snapPlacement(rect, bounds, otherRects = [], threshold = 8) {
    const alignX = snapAxis(rect.x, rect.width, bounds.width, otherRects, 'x', 'width', threshold);
    const alignY = snapAxis(rect.y, rect.height, bounds.height, otherRects, 'y', 'height', threshold);

    const spacingX = snapEqualSpacingAxis(
        rect.x, rect.width, bounds.width,
        alignY.offset, rect.height,
        otherRects, 'x', 'width', 'y', 'height', threshold
    );
    const spacingY = snapEqualSpacingAxis(
        rect.y, rect.height, bounds.height,
        alignX.offset, rect.width,
        otherRects, 'y', 'height', 'x', 'width', threshold
    );

    let finalX = alignX.offset;
    let guideX = alignX.guide;
    let activeSpacingX = null;
    if (spacingX && (alignX.guide === null || spacingX.distance < alignX.distance - 0.25)) {
        finalX = spacingX.offset;
        activeSpacingX = spacingX.spacing;
        guideX = matchesGuide(finalX, rect.width, bounds.width, otherRects, 'x', 'width');
    } else if (spacingX && Math.abs(spacingX.offset - finalX) <= 0.5) {
        activeSpacingX = spacingX.spacing;
    }

    let finalY = alignY.offset;
    let guideY = alignY.guide;
    let activeSpacingY = null;
    if (spacingY && (alignY.guide === null || spacingY.distance < alignY.distance - 0.25)) {
        finalY = spacingY.offset;
        activeSpacingY = spacingY.spacing;
        guideY = matchesGuide(finalY, rect.height, bounds.height, otherRects, 'y', 'height');
    } else if (spacingY && Math.abs(spacingY.offset - finalY) <= 0.5) {
        activeSpacingY = spacingY.spacing;
    }

    return {
        x: finalX,
        y: finalY,
        guides: {x: guideX, y: guideY},
        spacing: {x: activeSpacingX, y: activeSpacingY},
    };
}
