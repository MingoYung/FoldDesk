package cn.folddesk.live;

/**
 * Shared visual tokens and timing constants for Fold Desk's native cold-start experience.
 * Aligned with the accepted Obsidian Studio workbench palette (desk.css & launcher.svg).
 */
final class StartupTokens {
    private StartupTokens() {}

    // Core Obsidian Studio surfaces
    static final int BG_VOID = 0xFF07090D;
    static final int BG_CANVAS = 0xFF0B0E14;
    static final int BG_SCRIM = 0xEC07090D;
    static final int SURFACE_TOP = 0xFF171D2A;
    static final int SURFACE_BOTTOM = 0xFF10151F;
    static final int SURFACE_INNER = 0x10FFFFFF;

    // Hairlines & catchlights
    static final int LINE_FAINT = 0x12FFFFFF;
    static final int LINE_SUBTLE = 0x1EFFFFFF;
    static final int LINE_MEDIUM = 0x2EFFFFFF;
    static final int LINE_SPECULAR = 0x3DFFFFFF;

    // Optical alabaster & cool slate typography
    static final int INK_PRIMARY = 0xFFF4F6FA;
    static final int INK_SECONDARY = 0xFFB0BBCF;
    static final int INK_MUTED = 0xFF8B97AE;
    static final int INK_ON_PRIMARY = 0xFFFFFFFF;

    // Signature semantic accents
    static final int SAPPHIRE = 0xFF4EA1FF;
    static final int SAPPHIRE_BRIGHT = 0xFF7BC4FF;
    static final int SAPPHIRE_DEEP = 0xFF256CE0;
    static final int SAPPHIRE_BADGE_BG = 0x294EA1FF;
    static final int SAPPHIRE_BADGE_LINE = 0x6B7BC4FF;
    static final int SAPPHIRE_BADGE_INK = 0xFFD8EEFF;

    static final int CHAMPAGNE = 0xFFF0BE74;
    static final int CHAMPAGNE_BADGE_BG = 0x29F0BE74;
    static final int CHAMPAGNE_BADGE_LINE = 0x7AF0BE74;
    static final int CHAMPAGNE_BADGE_INK = 0xFFFDE8BE;

    static final int ROSE = 0xFFFB7185;
    static final int ROSE_BADGE_BG = 0x2EF43F5E;
    static final int ROSE_BADGE_LINE = 0x75FB7185;
    static final int ROSE_BADGE_INK = 0xFFFFD5DC;

    // Primary / secondary / danger-subtle button fills (verified WCAG AA >= 4.5:1)
    static final int BTN_PRIMARY_TOP = 0xFF266FD4;
    static final int BTN_PRIMARY_BOTTOM = 0xFF1D56B5;
    static final int BTN_PRIMARY_RIM = 0x739AD3FF;

    static final int BTN_SURFACE_TOP = 0xFF262F42;
    static final int BTN_SURFACE_BOTTOM = 0xFF1A2130;
    static final int BTN_SURFACE_RIM = 0x28FFFFFF;

    static final int BTN_GHOST_BG = 0x0DFFFFFF;
    static final int BTN_GHOST_RIM = 0x1FFFFFFF;

    static final int BTN_EXIT_BG = 0xFF241620;
    static final int BTN_EXIT_RIM = 0x6BFB7185;
    static final int BTN_EXIT_INK = 0xFFFDA4AF;

    static final int RIPPLE_LIGHT = 0x33FFFFFF;
    static final int RIPPLE_SAPPHIRE = 0x387BC4FF;
    static final int FOCUS_RING = 0xFF7BC4FF;

    // Tactile dimensions (dp)
    static final int MIN_TOUCH_TARGET_DP = 48;
    static final int PRIMARY_BUTTON_HEIGHT_DP = 50;
    static final int PANEL_RADIUS_DP = 18;
    static final int BUTTON_RADIUS_DP = 12;

    // Real lifecycle timings (ms)
    static final long SLOW_WAIT_DELAY_MS = 3000L;
    static final long LAUNCH_TIMEOUT_MS = 10000L;
    static final long BACK_DISMISS_TIMEOUT_MS = 500L;
    static final long HANDOFF_FADE_MS = 180L;
    static final long HINGE_CYCLE_MS = 1800L;

    static int withAlpha(int argb, int alpha) {
        int clamped = Math.max(0, Math.min(255, alpha));
        return (clamped << 24) | (argb & 0x00FFFFFF);
    }
}
