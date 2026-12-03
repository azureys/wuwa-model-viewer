package moe.wuwaviewer

import android.annotation.SuppressLint
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.google.ar.core.Anchor
import com.google.ar.core.Config
import com.google.ar.core.HitResult
import com.google.ar.core.Plane
import com.google.ar.core.TrackingFailureReason
import dev.romainguy.kotlin.math.Float3
import io.github.sceneview.ar.ARSceneView
import io.github.sceneview.ar.node.AnchorNode
import io.github.sceneview.node.ModelNode
import java.io.File
import kotlin.math.atan2
import kotlin.math.roundToInt

/**
 * "View in your room": the character exported by the viewer (a static .glb in its current pose) is placed
 * on a real floor or table through the camera with ARCore.
 *   tap a surface → place / move there · drag one finger → slide along the floor
 *   pinch → resize · twist two fingers → turn
 */
class ArActivity : ComponentActivity() {
    companion object {
        const val EXTRA_FILE = "file"
        const val EXTRA_TITLE = "title"
    }

    private lateinit var arView: ARSceneView
    private lateinit var hint: TextView
    private lateinit var sizeBtn: TextView
    private var model: ModelNode? = null
    private var anchorNode: AnchorNode? = null
    private var title = "Character"
    private var scale = 1f
    private var yaw = 0f
    private var sawPlane = false
    private var animated = false
    private var paused = false
    private lateinit var pauseBtn: TextView

    @SuppressLint("ClickableViewAccessibility")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        title = intent.getStringExtra(EXTRA_TITLE) ?: title
        val file = File(intent.getStringExtra(EXTRA_FILE) ?: run { finish(); return })

        val root = FrameLayout(this)
        arView = ARSceneView(
            this,
            sharedActivity = this,
            sharedLifecycle = lifecycle,
            sessionConfiguration = { session, config ->
                config.planeFindingMode = Config.PlaneFindingMode.HORIZONTAL
                config.lightEstimationMode = Config.LightEstimationMode.ENVIRONMENTAL_HDR
                // people and furniture in front of the character hide it, where the phone can measure depth
                config.depthMode = if (session.isDepthModeSupported(Config.DepthMode.AUTOMATIC)) Config.DepthMode.AUTOMATIC else Config.DepthMode.DISABLED
                config.instantPlacementMode = Config.InstantPlacementMode.DISABLED
            },
        )
        root.addView(arView, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))

        // every touch goes through our own gestures (placing, sliding, pinch, twist)
        val touch = View(this)
        root.addView(touch, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        val gestures = Gestures()
        touch.setOnTouchListener { _, e -> gestures.onTouch(e); true }

        // top: close + name
        val top = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        top.addView(pill("✕", 20f) { finish() }, LinearLayout.LayoutParams(dp(44), dp(44)))
        top.addView(TextView(this).apply {
            text = title; setTextColor(Color.WHITE); textSize = 16f; typeface = Typeface.DEFAULT_BOLD
            setShadowLayer(6f, 0f, 1f, 0x99000000.toInt()); setPadding(dp(12), 0, 0, 0)
        })
        root.addView(top, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP).apply { setMargins(dp(12), dp(12), dp(12), 0) })

        // bottom: hint + actions
        val bottom = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER_HORIZONTAL }
        hint = TextView(this).apply {
            setTextColor(Color.WHITE); textSize = 14f; gravity = Gravity.CENTER
            background = glass(); setPadding(dp(16), dp(10), dp(16), dp(10))
        }
        bottom.addView(hint, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER }
        sizeBtn = pill("Real size", 14f) { setScale(1f) }
        row.addView(sizeBtn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(42)).apply { setMargins(dp(5), 0, dp(5), 0) })
        row.addView(pill("Turn to me", 14f) { faceCamera() }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(42)).apply { setMargins(dp(5), 0, dp(5), 0) })
        pauseBtn = pill("Pause", 14f) { togglePause() }
        row.addView(pauseBtn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(42)).apply { setMargins(dp(5), 0, dp(5), 0) })
        bottom.addView(row, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(10) })
        root.addView(bottom, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM).apply { setMargins(dp(12), 0, dp(12), dp(20)) })

        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val b = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            v.setPadding(b.left, b.top, b.right, b.bottom)
            insets
        }
        setContentView(root)
        updateUi()

        arView.planeRenderer.isEnabled = true
        arView.onSessionUpdated = { _, frame ->
            if (!sawPlane && frame.getUpdatedTrackables(Plane::class.java).any { it.trackingState == com.google.ar.core.TrackingState.TRACKING }) {
                sawPlane = true; updateUi()
            }
        }
        arView.onTrackingFailureChanged = { reason -> updateUi(reason) }
        arView.onSessionFailed = { e ->
            hint.text = "AR is not available on this phone: ${e.message ?: e.javaClass.simpleName}"
        }

        // the model loads while ARCore looks for the floor
        try {
            val instance = arView.modelLoader.createModelInstance(file)
            // the recorded loop (animation, physics, expression) plays by itself
            model = ModelNode(modelInstance = instance, autoAnimate = true).apply { isShadowCaster = true }
            animated = (model?.animator?.animationCount ?: 0) > 0
            updateUi()
        } catch (e: Exception) {
            hint.text = "Could not load the character: ${e.message}"
        }
    }

    private fun updateUi(reason: TrackingFailureReason? = arView.trackingFailureReason) {
        hint.text = when {
            reason != null && reason != TrackingFailureReason.NONE -> when (reason) {
                TrackingFailureReason.INSUFFICIENT_LIGHT -> "Too dark: turn on a light"
                TrackingFailureReason.EXCESSIVE_MOTION -> "Move the phone more slowly"
                TrackingFailureReason.INSUFFICIENT_FEATURES -> "Point at a floor or table with some texture"
                TrackingFailureReason.CAMERA_UNAVAILABLE -> "The camera is busy in another app"
                else -> "Move the phone slowly"
            }
            anchorNode != null -> "Drag to move · pinch to resize · twist to turn"
            sawPlane -> "Tap the floor to place $title"
            else -> "Move the phone slowly to find the floor"
        }
        sizeBtn.text = if (scale == 1f) "Real size" else "${(scale * 100).roundToInt()}% · Real size"
        sizeBtn.alpha = if (anchorNode != null) 1f else 0.5f
        pauseBtn.visibility = if (animated) View.VISIBLE else View.GONE
        pauseBtn.text = if (paused) "Play" else "Pause"
    }

    private fun hitFloor(x: Float, y: Float): HitResult? =
        arView.hitTestAR(x, y, planeTypes = setOf(Plane.Type.HORIZONTAL_UPWARD_FACING))

    // Put the character at a hit point (first time: facing the camera).
    private fun placeAt(hit: HitResult) {
        val m = model ?: return
        val anchor: Anchor = hit.createAnchor()
        val node = anchorNode
        if (node == null) {
            val n = AnchorNode(arView.engine, anchor)
            n.addChildNode(m)
            arView.addChildNode(n)
            anchorNode = n
            arView.planeRenderer.isVisible = false
            faceCamera()
            setScale(scale)
        } else {
            val old = node.anchor
            node.anchor = anchor
            old.detach()
        }
        updateUi()
    }

    private fun togglePause() {
        val m = model ?: return
        paused = !paused
        for (i in 0 until m.animator.animationCount) m.setAnimationSpeed(i, if (paused) 0f else 1f)
        updateUi()
    }

    private fun faceCamera() {
        val n = anchorNode ?: return
        val cam = arView.cameraNode.worldPosition
        val p = n.worldPosition
        yaw = Math.toDegrees(atan2((cam.x - p.x).toDouble(), (cam.z - p.z).toDouble())).toFloat()
        model?.rotation = Float3(0f, yaw, 0f)
    }

    private fun setScale(s: Float) {
        scale = s.coerceIn(0.05f, 10f)
        model?.scale = Float3(scale)
        updateUi()
    }

    private inner class Gestures {
        private var downX = 0f; private var downY = 0f
        private var moved = false
        private var multi = false
        private var lastAngle = 0f
        private val pinch = ScaleGestureDetector(this@ArActivity, object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
            override fun onScale(d: ScaleGestureDetector): Boolean {
                if (anchorNode != null) setScale(scale * d.scaleFactor)
                return true
            }
        })

        private fun angle(e: MotionEvent) =
            Math.toDegrees(atan2((e.getY(1) - e.getY(0)).toDouble(), (e.getX(1) - e.getX(0)).toDouble())).toFloat()

        fun onTouch(e: MotionEvent) {
            pinch.onTouchEvent(e)
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> { downX = e.x; downY = e.y; moved = false; multi = false }
                MotionEvent.ACTION_POINTER_DOWN -> { multi = true; if (e.pointerCount >= 2) lastAngle = angle(e) }
                MotionEvent.ACTION_MOVE -> {
                    if (e.pointerCount >= 2) {
                        val a = angle(e)
                        var d = a - lastAngle
                        if (d > 180) d -= 360; if (d < -180) d += 360
                        lastAngle = a
                        if (anchorNode != null) { yaw -= d; model?.rotation = Float3(0f, yaw, 0f) }
                    } else if (!multi) {
                        if (!moved && (Math.abs(e.x - downX) > dp(8) || Math.abs(e.y - downY) > dp(8))) moved = true
                        if (moved && anchorNode != null) hitFloor(e.x, e.y)?.let { placeAt(it) }
                    }
                }
                MotionEvent.ACTION_UP -> {
                    if (!moved && !multi) {
                        val hit = hitFloor(e.x, e.y)
                        if (hit != null) placeAt(hit)
                        else if (model != null) hint.text = if (sawPlane) "Tap on the dotted floor area" else "Move the phone slowly to find the floor"
                    }
                }
            }
        }
    }

    private fun dp(v: Int) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).roundToInt()

    private fun glass() = GradientDrawable().apply { cornerRadius = dp(999).toFloat(); setColor(0x8C14161E.toInt()); setStroke(dp(1), 0x33FFFFFF) }

    private fun pill(label: String, size: Float, onClick: () -> Unit) = TextView(this).apply {
        text = label; textSize = size; setTextColor(Color.WHITE); gravity = Gravity.CENTER
        typeface = Typeface.DEFAULT_BOLD
        background = glass(); setPadding(dp(14), 0, dp(14), 0)
        isClickable = true; setOnClickListener { onClick() }
    }

    override fun onDestroy() {
        anchorNode?.anchor?.detach()
        super.onDestroy()
    }
}
