package cn.folddesk.live;

/**
 * Pure-Java responsive layout specification for Fold Desk's native startup surfaces.
 * Adapts structurally across narrow folded outer screens, unfolded wide/square screens,
 * landscape short screens, multi-window splits, and large Android system font scales.
 */
final class StartupLayoutMetrics {
    enum LayoutMode {
        /** Narrow / standard portrait screen (e.g. 320-559dp wide, >= 440dp tall). */
        NARROW_STACK,
        /** Unfolded foldable or tablet (>= 560dp wide, >= 440dp tall) with recovery/panel actions. */
        EXPANDED_SPLIT,
        /** Wide but short viewport (>= 520dp wide, < 440dp tall, e.g. phone landscape). */
        SHORT_SPLIT,
        /** Narrow and short viewport (< 520dp wide, < 440dp tall, e.g. split-screen multitasking). */
        SHORT_COMPACT
    }

    final LayoutMode mode;
    final int viewportWidthDp;
    final int viewportHeightDp;
    final float fontScale;
    final boolean splitColumns;
    final boolean horizontalBrandHeader;
    final boolean twoColumnSecondaryActions;
    final int paddingHorizontalDp;
    final int paddingVerticalDp;
    final int maxContentWidthDp;
    final int leftPaneWeight;
    final int rightPaneWeight;
    final int columnGapDp;
    final int sectionGapDp;
    final int emblemSizeDp;
    final int panelPaddingHorizontalDp;
    final int panelPaddingVerticalDp;
    final int brandTextSp;
    final int subtitleTextSp;
    final int headlineTextSp;
    final int bodyTextSp;
    final int metaTextSp;
    final int primaryButtonHeightDp;
    final int secondaryButtonHeightDp;
    final int buttonGapDp;

    private StartupLayoutMetrics(
            LayoutMode mode,
            int viewportWidthDp,
            int viewportHeightDp,
            float fontScale,
            boolean splitColumns,
            boolean horizontalBrandHeader,
            boolean twoColumnSecondaryActions,
            int paddingHorizontalDp,
            int paddingVerticalDp,
            int maxContentWidthDp,
            int leftPaneWeight,
            int rightPaneWeight,
            int columnGapDp,
            int sectionGapDp,
            int emblemSizeDp,
            int panelPaddingHorizontalDp,
            int panelPaddingVerticalDp,
            int brandTextSp,
            int subtitleTextSp,
            int headlineTextSp,
            int bodyTextSp,
            int metaTextSp,
            int primaryButtonHeightDp,
            int secondaryButtonHeightDp,
            int buttonGapDp) {
        this.mode = mode;
        this.viewportWidthDp = viewportWidthDp;
        this.viewportHeightDp = viewportHeightDp;
        this.fontScale = fontScale;
        this.splitColumns = splitColumns;
        this.horizontalBrandHeader = horizontalBrandHeader;
        this.twoColumnSecondaryActions = twoColumnSecondaryActions;
        this.paddingHorizontalDp = paddingHorizontalDp;
        this.paddingVerticalDp = paddingVerticalDp;
        this.maxContentWidthDp = maxContentWidthDp;
        this.leftPaneWeight = leftPaneWeight;
        this.rightPaneWeight = rightPaneWeight;
        this.columnGapDp = columnGapDp;
        this.sectionGapDp = sectionGapDp;
        this.emblemSizeDp = emblemSizeDp;
        this.panelPaddingHorizontalDp = panelPaddingHorizontalDp;
        this.panelPaddingVerticalDp = panelPaddingVerticalDp;
        this.brandTextSp = brandTextSp;
        this.subtitleTextSp = subtitleTextSp;
        this.headlineTextSp = headlineTextSp;
        this.bodyTextSp = bodyTextSp;
        this.metaTextSp = metaTextSp;
        this.primaryButtonHeightDp = primaryButtonHeightDp;
        this.secondaryButtonHeightDp = secondaryButtonHeightDp;
        this.buttonGapDp = buttonGapDp;
    }

    static StartupLayoutMetrics compute(int widthDp, int heightDp, boolean hasActions, float rawFontScale) {
        int safeW = Math.max(240, widthDp);
        int safeH = Math.max(240, heightDp);
        float scale = rawFontScale > 0.5f ? Math.min(2.0f, rawFontScale) : 1.0f;
        boolean largeFont = scale >= 1.25f;

        if (safeH < 440) {
            if (safeW >= 520) {
                int padH = 20;
                int maxW = Math.min(safeW - padH * 2, 760);
                return new StartupLayoutMetrics(
                        LayoutMode.SHORT_SPLIT,
                        safeW,
                        safeH,
                        scale,
                        true,
                        false,
                        !largeFont && safeW >= 640,
                        padH,
                        12,
                        maxW,
                        42,
                        58,
                        20,
                        10,
                        58,
                        16,
                        14,
                        19,
                        12,
                        18,
                        13,
                        12,
                        48,
                        48,
                        8);
            }
            int padH = 14;
            int maxW = Math.min(safeW - padH * 2, 420);
            return new StartupLayoutMetrics(
                    LayoutMode.SHORT_COMPACT,
                    safeW,
                    safeH,
                    scale,
                    false,
                    true,
                    false,
                    padH,
                    12,
                    maxW,
                    100,
                    100,
                    0,
                    10,
                    44,
                    14,
                    12,
                    18,
                    12,
                    17,
                    13,
                    12,
                    48,
                    48,
                    8);
        }

        if (safeW >= 560 && hasActions) {
            int padH = 28;
            int maxW = Math.min(safeW - padH * 2, 760);
            return new StartupLayoutMetrics(
                    LayoutMode.EXPANDED_SPLIT,
                    safeW,
                    safeH,
                    scale,
                    true,
                    false,
                    !largeFont && maxW >= 640,
                    padH,
                    24,
                    maxW,
                    44,
                    56,
                    28,
                    16,
                    88,
                    22,
                    20,
                    24,
                    13,
                    20,
                    14,
                    12,
                    50,
                    48,
                    10);
        }

        // Narrow portrait OR unfolded fast-launch showcase (centered editorial balance)
        boolean spacious = safeW >= 560;
        int padH = safeW < 340 ? 16 : (spacious ? 32 : 22);
        int maxW = spacious ? Math.min(safeW - padH * 2, 460) : Math.min(safeW - padH * 2, 412);
        int emblemDp = spacious
                ? (hasActions ? 88 : 96)
                : (safeW < 340 ? (hasActions ? 66 : 74) : (hasActions ? 76 : 86));
        return new StartupLayoutMetrics(
                LayoutMode.NARROW_STACK,
                safeW,
                safeH,
                scale,
                false,
                false,
                false,
                padH,
                20,
                maxW,
                100,
                100,
                0,
                spacious ? 22 : (hasActions ? 16 : 20),
                emblemDp,
                safeW < 340 ? 16 : 20,
                18,
                spacious ? 24 : 22,
                13,
                safeW < 340 ? 18 : 20,
                14,
                12,
                50,
                48,
                10);
    }

    /**
     * Checks whether the layout structure changed in a way that requires rebuilding/updating bounds.
     */
    boolean structurallySameAs(StartupLayoutMetrics other) {
        if (other == null) return false;
        return mode == other.mode
                && splitColumns == other.splitColumns
                && horizontalBrandHeader == other.horizontalBrandHeader
                && twoColumnSecondaryActions == other.twoColumnSecondaryActions
                && maxContentWidthDp == other.maxContentWidthDp
                && emblemSizeDp == other.emblemSizeDp
                && paddingHorizontalDp == other.paddingHorizontalDp
                && paddingVerticalDp == other.paddingVerticalDp;
    }
}
