package cn.folddesk.live;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RadialGradient;
import android.graphics.RectF;
import android.graphics.Shader;
import android.view.View;
import android.view.animation.LinearInterpolator;

/**
 * Crisp vector-drawn Fold Desk folded dual-pane emblem with an authored focal animation:
 * a restrained optical light sweep along the central titanium hinge while startup is active.
 *
 * All Paths and Shaders are cached in onSizeChanged() so onDraw() performs zero allocations.
 * Automatically honors Android's Reduce Motion (ValueAnimator.areAnimatorsEnabled()).
 */
final class StartupEmblemView extends View {
    private final Paint auraPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint ringPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint leftFillPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint leftRimPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint glassFillPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint glassRimPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint barPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint cursorPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint rightFillPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint rightRimPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint tickPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint hingeBasePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint hingeGlowPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint keyHousingPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint keyHousingRimPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint keyFacePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint keyFaceRimPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint keyLegendPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint pipPaint = new Paint(Paint.ANTI_ALIAS_FLAG);

    private final Path leftPanePath = new Path();
    private final Path leftGlassPath = new Path();
    private final Path cursorPath = new Path();
    private final Path rightPanePath = new Path();
    private final Path keyLegendPath = new Path();
    private final RectF hingeBaseRect = new RectF();
    private final RectF hingeCoreRect = new RectF();
    private final RectF keyHousingRect = new RectF();
    private final RectF keyFaceRect = new RectF();
    private final RectF sweepRect = new RectF();

    private ValueAnimator hingeAnimator;
    private float sweepPhase = 0.35f;
    private StartupStateMachine.Tone tone = StartupStateMachine.Tone.SAPPHIRE;
    private boolean animateRequested = true;
    private boolean hostActive = true;
    private boolean attached;
    private float cachedSize;

    StartupEmblemView(Context context) {
        super(context);
        setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);

        ringPaint.setStyle(Paint.Style.STROKE);
        leftRimPaint.setStyle(Paint.Style.STROKE);
        glassFillPaint.setColor(0x30D8EEFF);
        glassRimPaint.setStyle(Paint.Style.STROKE);
        glassRimPaint.setColor(0x58FFFFFF);
        barPaint.setStyle(Paint.Style.STROKE);
        barPaint.setStrokeCap(Paint.Cap.ROUND);
        barPaint.setColor(0xBCFFFFFF);
        cursorPaint.setColor(0xFFFFFFFF);
        rightRimPaint.setStyle(Paint.Style.STROKE);
        tickPaint.setStyle(Paint.Style.STROKE);
        tickPaint.setStrokeCap(Paint.Cap.ROUND);
        tickPaint.setColor(0x997DD3FC);
        hingeBasePaint.setColor(0xFF5A687E);
        keyHousingRimPaint.setStyle(Paint.Style.STROKE);
        keyHousingRimPaint.setColor(0x4AFFFFFF);
        keyFaceRimPaint.setStyle(Paint.Style.STROKE);
        keyFaceRimPaint.setColor(0xE0FFFFFF);
        keyLegendPaint.setStyle(Paint.Style.STROKE);
        keyLegendPaint.setStrokeCap(Paint.Cap.ROUND);
        keyLegendPaint.setStrokeJoin(Paint.Join.ROUND);
        keyLegendPaint.setColor(0xFF111622);
        pipPaint.setColor(StartupTokens.CHAMPAGNE);
    }

    void setVisualState(StartupStateMachine.Tone nextTone, boolean animate) {
        StartupStateMachine.Tone resolved = nextTone == null ? StartupStateMachine.Tone.SAPPHIRE : nextTone;
        boolean toneChanged = this.tone != resolved;
        this.tone = resolved;
        this.animateRequested = animate;
        if (toneChanged && cachedSize > 0f) {
            rebuildToneShaders(cachedSize);
        }
        syncAnimator();
        invalidate();
    }

    void setHostActive(boolean active) {
        if (this.hostActive == active) return;
        this.hostActive = active;
        syncAnimator();
    }

    void dispose() {
        animateRequested = false;
        hostActive = false;
        stopAnimator();
    }

    @Override
    protected void onAttachedToWindow() {
        super.onAttachedToWindow();
        attached = true;
        syncAnimator();
    }

    @Override
    protected void onDetachedFromWindow() {
        attached = false;
        stopAnimator();
        super.onDetachedFromWindow();
    }

    @Override
    protected void onSizeChanged(int w, int h, int oldw, int oldh) {
        super.onSizeChanged(w, h, oldw, oldh);
        float size = Math.min(w, h);
        cachedSize = size;
        if (size <= 0f) return;
        rebuildGeometry(size);
        rebuildToneShaders(size);
    }

    private float s(float unit, float size) {
        return (unit / 1024f) * size;
    }

    private void rebuildGeometry(float size) {
        ringPaint.setStrokeWidth(Math.max(1f, s(8f, size)));
        leftRimPaint.setStrokeWidth(Math.max(1f, s(10f, size)));
        glassRimPaint.setStrokeWidth(Math.max(1f, s(6f, size)));
        barPaint.setStrokeWidth(Math.max(1.5f, s(20f, size)));
        rightRimPaint.setStrokeWidth(Math.max(1f, s(9f, size)));
        tickPaint.setStrokeWidth(Math.max(1f, s(9f, size)));
        keyHousingRimPaint.setStrokeWidth(Math.max(1f, s(8f, size)));
        keyFaceRimPaint.setStrokeWidth(Math.max(1f, s(7f, size)));
        keyLegendPaint.setStrokeWidth(Math.max(2f, s(32f, size)));

        // Left folded display pane (glacier sapphire crystal)
        leftPanePath.reset();
        leftPanePath.moveTo(s(226, size), s(212, size));
        leftPanePath.quadTo(s(178, size), s(216, size), s(178, size), s(264, size));
        leftPanePath.lineTo(s(178, size), s(760, size));
        leftPanePath.quadTo(s(178, size), s(808, size), s(226, size), s(812, size));
        leftPanePath.lineTo(s(484, size), s(842, size));
        leftPanePath.quadTo(s(504, size), s(844, size), s(504, size), s(822, size));
        leftPanePath.lineTo(s(504, size), s(202, size));
        leftPanePath.quadTo(s(504, size), s(180, size), s(484, size), s(182, size));
        leftPanePath.close();

        // Inner frosted desktop canvas on left pane
        leftGlassPath.reset();
        leftGlassPath.moveTo(s(250, size), s(326, size));
        leftGlassPath.quadTo(s(228, size), s(328, size), s(228, size), s(350, size));
        leftGlassPath.lineTo(s(228, size), s(592, size));
        leftGlassPath.quadTo(s(228, size), s(614, size), s(250, size), s(616, size));
        leftGlassPath.lineTo(s(446, size), s(632, size));
        leftGlassPath.quadTo(s(464, size), s(634, size), s(464, size), s(612, size));
        leftGlassPath.lineTo(s(464, size), s(332, size));
        leftGlassPath.quadTo(s(464, size), s(310, size), s(446, size), s(312, size));
        leftGlassPath.close();

        // Crisp remote desktop cursor
        cursorPath.reset();
        cursorPath.moveTo(s(354, size), s(434, size));
        cursorPath.lineTo(s(354, size), s(562, size));
        cursorPath.lineTo(s(388, size), s(530, size));
        cursorPath.lineTo(s(414, size), s(576, size));
        cursorPath.lineTo(s(436, size), s(562, size));
        cursorPath.lineTo(s(410, size), s(516, size));
        cursorPath.lineTo(s(454, size), s(514, size));
        cursorPath.close();

        // Right folded anodized titanium tactile deck
        rightPanePath.reset();
        rightPanePath.moveTo(s(540, size), s(182, size));
        rightPanePath.quadTo(s(520, size), s(180, size), s(520, size), s(202, size));
        rightPanePath.lineTo(s(520, size), s(822, size));
        rightPanePath.quadTo(s(520, size), s(844, size), s(540, size), s(842, size));
        rightPanePath.lineTo(s(798, size), s(812, size));
        rightPanePath.quadTo(s(846, size), s(808, size), s(846, size), s(760, size));
        rightPanePath.lineTo(s(846, size), s(264, size));
        rightPanePath.quadTo(s(846, size), s(216, size), s(798, size), s(212, size));
        rightPanePath.close();

        hingeBaseRect.set(s(501, size), s(184, size), s(523, size), s(840, size));
        hingeCoreRect.set(s(507, size), s(202, size), s(517, size), s(822, size));

        keyHousingRect.set(s(556, size), s(382, size), s(810, size), s(636, size));
        keyFaceRect.set(s(578, size), s(396, size), s(788, size), s(602, size));

        keyLegendPath.reset();
        keyLegendPath.moveTo(s(642, size), s(548, size));
        keyLegendPath.lineTo(s(642, size), s(450, size));
        keyLegendPath.lineTo(s(718, size), s(450, size));
        keyLegendPath.moveTo(s(642, size), s(500, size));
        keyLegendPath.lineTo(s(700, size), s(500, size));

        leftFillPaint.setShader(new LinearGradient(
                s(180, size), s(185, size), s(504, size), s(840, size),
                new int[]{0xFF76C7FF, 0xFF3582F6, 0xFF193E92, 0xFF0D1D48},
                new float[]{0f, 0.30f, 0.72f, 1f},
                Shader.TileMode.CLAMP));

        leftRimPaint.setShader(new LinearGradient(
                s(178, size), s(182, size), s(504, size), s(842, size),
                new int[]{0xD8E6F5FF, 0x7880C6FF, 0x4C1E3A8A},
                new float[]{0f, 0.50f, 1f},
                Shader.TileMode.CLAMP));

        rightFillPaint.setShader(new LinearGradient(
                s(520, size), s(182, size), s(846, size), s(842, size),
                new int[]{0xFF2D3547, 0xFF1A202D, 0xFF10131C},
                new float[]{0f, 0.45f, 1f},
                Shader.TileMode.CLAMP));

        rightRimPaint.setShader(new LinearGradient(
                s(520, size), s(182, size), s(846, size), s(842, size),
                new int[]{0x66F8FAFC, 0x3894A3B8, 0x26334155},
                new float[]{0f, 0.50f, 1f},
                Shader.TileMode.CLAMP));

        keyHousingPaint.setShader(new LinearGradient(
                s(560, size), s(382, size), s(806, size), s(636, size),
                new int[]{0xFF434D63, 0xFF232938, 0xFF11151F},
                new float[]{0f, 0.50f, 1f},
                Shader.TileMode.CLAMP));

        keyFacePaint.setShader(new LinearGradient(
                s(578, size), s(396, size), s(788, size), s(602, size),
                new int[]{0xFFFFFFFF, 0xFFE2EBF6, 0xFFB4C5DC},
                new float[]{0f, 0.48f, 1f},
                Shader.TileMode.CLAMP));
    }

    private void rebuildToneShaders(float size) {
        int auraCenter;
        int ringColor;
        switch (tone) {
            case CHAMPAGNE:
                auraCenter = 0x38F0BE74;
                ringColor = 0x45F0BE74;
                break;
            case ROSE:
                auraCenter = 0x36FB7185;
                ringColor = 0x4DFB7185;
                break;
            case NEUTRAL:
                auraCenter = 0x247BC4FF;
                ringColor = 0x22FFFFFF;
                break;
            case SAPPHIRE:
            default:
                auraCenter = 0x3856ACFF;
                ringColor = 0x24FFFFFF;
                break;
        }
        auraPaint.setShader(new RadialGradient(
                size * 0.5f, size * 0.5f, size * 0.50f,
                new int[]{auraCenter, StartupTokens.withAlpha(auraCenter, 18), 0x0007090D},
                new float[]{0f, 0.58f, 1f},
                Shader.TileMode.CLAMP));
        ringPaint.setColor(ringColor);
    }

    private boolean canRunMotion() {
        return attached && hostActive && animateRequested && ValueAnimator.areAnimatorsEnabled();
    }

    private void syncAnimator() {
        if (canRunMotion()) {
            if (hingeAnimator == null) {
                hingeAnimator = ValueAnimator.ofFloat(0f, 1f);
                hingeAnimator.setDuration(StartupTokens.HINGE_CYCLE_MS);
                hingeAnimator.setRepeatCount(ValueAnimator.INFINITE);
                hingeAnimator.setRepeatMode(ValueAnimator.RESTART);
                hingeAnimator.setInterpolator(new LinearInterpolator());
                hingeAnimator.addUpdateListener(anim -> {
                    sweepPhase = (Float) anim.getAnimatedValue();
                    invalidate();
                });
            }
            if (!hingeAnimator.isStarted()) {
                hingeAnimator.start();
            }
        } else {
            stopAnimator();
            sweepPhase = 0.5f;
        }
    }

    private void stopAnimator() {
        if (hingeAnimator != null) {
            hingeAnimator.cancel();
            hingeAnimator.removeAllUpdateListeners();
            hingeAnimator = null;
        }
    }

    @Override
    protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        float size = cachedSize;
        if (size <= 0f) return;

        float dx = (getWidth() - size) * 0.5f;
        float dy = (getHeight() - size) * 0.5f;
        canvas.save();
        canvas.translate(dx, dy);

        // 1. Soft semantic studio aura & optical alignment ring
        canvas.drawCircle(size * 0.5f, size * 0.5f, size * 0.50f, auraPaint);
        canvas.drawCircle(size * 0.5f, size * 0.5f, s(468, size), ringPaint);

        // 2. Left glacier sapphire display pane + frosted desktop glass + pointer
        canvas.drawPath(leftPanePath, leftFillPaint);
        canvas.drawPath(leftPanePath, leftRimPaint);
        canvas.drawPath(leftGlassPath, glassFillPaint);
        canvas.drawPath(leftGlassPath, glassRimPaint);
        canvas.drawLine(s(264, size), s(370, size), s(346, size), s(364, size), barPaint);
        canvas.drawPath(cursorPath, cursorPaint);

        // 3. Right anodized titanium tactile deck + alignment crosshair ticks
        canvas.drawPath(rightPanePath, rightFillPaint);
        canvas.drawPath(rightPanePath, rightRimPaint);
        canvas.drawLine(s(683, size), s(280, size), s(683, size), s(346, size), tickPaint);
        canvas.drawLine(s(683, size), s(676, size), s(683, size), s(742, size), tickPaint);

        // 4. Central precision titanium fold hinge with restrained optical light sweep
        float hingeR = s(11, size);
        canvas.drawRoundRect(hingeBaseRect, hingeR, hingeR, hingeBasePaint);
        drawHingeSweep(canvas, size);

        // 5. Hero floating tactile 'F' keycap + champagne precision pip
        float housingR = s(58, size);
        canvas.drawRoundRect(keyHousingRect, housingR, housingR, keyHousingPaint);
        canvas.drawRoundRect(keyHousingRect, housingR, housingR, keyHousingRimPaint);
        float faceR = s(44, size);
        canvas.drawRoundRect(keyFaceRect, faceR, faceR, keyFacePaint);
        canvas.drawRoundRect(keyFaceRect, faceR, faceR, keyFaceRimPaint);
        canvas.drawPath(keyLegendPath, keyLegendPaint);
        canvas.drawCircle(s(732, size), s(544, size), s(16, size), pipPaint);

        canvas.restore();
    }

    private void drawHingeSweep(Canvas canvas, float size) {
        int coreAccent;
        switch (tone) {
            case CHAMPAGNE:
                coreAccent = StartupTokens.CHAMPAGNE;
                break;
            case ROSE:
                coreAccent = StartupTokens.ROSE;
                break;
            case NEUTRAL:
                coreAccent = 0xFFDCEBFF;
                break;
            case SAPPHIRE:
            default:
                coreAccent = StartupTokens.SAPPHIRE_BRIGHT;
                break;
        }
        float coreR = s(5, size);
        // Base calm titanium sheen on the hinge core
        hingeGlowPaint.setColor(StartupTokens.withAlpha(coreAccent, animateRequested ? 95 : 150));
        canvas.drawRoundRect(hingeCoreRect, coreR, coreR, hingeGlowPaint);

        if (!animateRequested) return;

        // Traveling luminous pulse along the fold hinge (calmly centered when Reduce Motion is on)
        float travel = ValueAnimator.areAnimatorsEnabled()
                ? (float) (0.5 - 0.5 * Math.cos(sweepPhase * 2.0 * Math.PI))
                : 0.5f;
        float top = hingeCoreRect.top;
        float span = hingeCoreRect.height();
        float bandHeight = span * 0.38f;
        float centerY = top + bandHeight * 0.5f + travel * (span - bandHeight);

        // Soft outer luminous halo along the fold hinge during active waiting
        float haloPadX = s(10, size);
        sweepRect.set(
                hingeCoreRect.left - haloPadX,
                centerY - bandHeight * 0.58f,
                hingeCoreRect.right + haloPadX,
                centerY + bandHeight * 0.58f);
        hingeGlowPaint.setColor(StartupTokens.withAlpha(coreAccent, 72));
        canvas.drawRoundRect(sweepRect, coreR * 2f, coreR * 2f, hingeGlowPaint);

        sweepRect.set(hingeCoreRect.left, centerY - bandHeight * 0.5f, hingeCoreRect.right, centerY + bandHeight * 0.5f);
        hingeGlowPaint.setColor(StartupTokens.withAlpha(coreAccent, 235));
        canvas.drawRoundRect(sweepRect, coreR, coreR, hingeGlowPaint);

        float innerBand = bandHeight * 0.44f;
        sweepRect.set(hingeCoreRect.left, centerY - innerBand * 0.5f, hingeCoreRect.right, centerY + innerBand * 0.5f);
        hingeGlowPaint.setColor(0xFAFFFFFF);
        canvas.drawRoundRect(sweepRect, coreR, coreR, hingeGlowPaint);
    }
}
