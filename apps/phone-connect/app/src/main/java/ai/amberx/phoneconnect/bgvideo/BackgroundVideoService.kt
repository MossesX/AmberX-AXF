package ai.amberx.axf.phoneconnect.bgvideo

import android.Manifest
import android.annotation.SuppressLint
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.media.MediaCodec
import android.media.MediaRecorder
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.PowerManager
import android.util.Range
import android.util.Size
import android.view.Surface
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import ai.amberx.axf.phoneconnect.MainActivity
import ai.amberx.axf.phoneconnect.R
import java.io.File

/**
 * Background video recorder: a camera|microphone foreground service with an ongoing notification (elapsed time, Stop)
 * that keeps recording with the screen off. Camera2 + MediaRecorder (CameraX is not in the app): the camera draws into
 * one persistent input surface for the whole recording, and every 30 minutes a fresh MediaRecorder takes that surface
 * over, so parts follow each other without reopening the camera. Files: `Video - <yyyy-MM-dd HH-mm> - partN.mp4` in
 * [BgVideo.recordingsDir]. A partial wake lock is held while recording.
 *
 * Start it only through [BgVideo.request]: Android lets a camera/microphone foreground service start only while the
 * app or its overlay is in the foreground, and the refusal reason says so.
 */
class BackgroundVideoService : Service() {
    private lateinit var thread: HandlerThread
    private lateinit var handler: Handler
    private var camera: CameraDevice? = null
    private var session: CameraCaptureSession? = null
    private var surface: Surface? = null
    private var recorder: MediaRecorder? = null
    private var wake: PowerManager.WakeLock? = null
    private var part = 0
    private var startedAt = 0L
    private var front = false
    private var audio = false
    private var size = Size(1920, 1080)
    private var bitRate = 12_000_000
    private var orientation = 90
    private var fps = 30
    private var partMs = BgVideo.PART_MS
    private var wanted: Intent? = null
    @Volatile private var stopping = false
    /** Begun and not finished (covers the seconds before the camera runs); mirrored in [BgVideo.active]. */
    private var active: Boolean
        get() = BgVideo.active
        set(v) { BgVideo.active = v }
    private val rotate = Runnable { nextPart() }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        thread = HandlerThread("bg-video").apply { start() }
        handler = Handler(thread.looper)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            BgVideo.ACTION_START -> if (!active) begin(intent)
            BgVideo.ACTION_STOP -> if (active) handler.post { finish(BgVideo.STATE_STOPPED, "") } else { BgVideo.broadcast(this, BgVideo.STATE_STOPPED, "", ""); stopSelf() }
            BgVideo.ACTION_TOGGLE -> if (active) handler.post { finish(BgVideo.STATE_STOPPED, "") } else begin(intent)
            else -> if (!active) stopSelf()
        }
        return START_NOT_STICKY
    }

    /** Foreground first (Android needs it within seconds of the start), then the camera on the recorder thread. */
    private fun begin(intent: Intent?) {
        wanted = intent
        audio = BgVideo.recordMic(this) && BgVideo.granted(this, Manifest.permission.RECORD_AUDIO)
        front = BgVideo.front(this, intent)
        fps = BgVideo.fps(this, intent)
        partMs = BgVideo.partMs(this)
        startedAt = System.currentTimeMillis()
        part = 1
        stopping = false
        active = true
        channel()
        var types = ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
        if (audio) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
        try {
            ServiceCompat.startForeground(this, NOTE, note(), if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) types else 0)
        } catch (e: RuntimeException) { // SecurityException / ForegroundServiceStartNotAllowedException: not in the foreground
            active = false
            stopping = true // nothing to close; onDestroy must not report a second state
            val camera = BgVideo.granted(this, Manifest.permission.CAMERA)
            BgVideo.broadcast(this, BgVideo.STATE_ERROR, getString(if (camera) R.string.bgvideo_refused_foreground else R.string.bgvideo_refused_camera), "",
                if (camera) "needs-phone-tap" else "no-permission")
            stopSelf()
            return
        }
        handler.post { openCamera() }
    }

    @SuppressLint("MissingPermission") // CAMERA is checked by BgVideo.refusal before the service is started
    private fun openCamera() {
        val cm = getSystemService(CameraManager::class.java)
        val facing = if (front) CameraCharacteristics.LENS_FACING_FRONT else CameraCharacteristics.LENS_FACING_BACK
        val id = runCatching { cm.cameraIdList.firstOrNull { cm.getCameraCharacteristics(it).get(CameraCharacteristics.LENS_FACING) == facing } }.getOrNull()
        if (id == null) { finish(BgVideo.STATE_ERROR, getString(R.string.bgvideo_no_camera, if (front) "front" else "back"), "not-supported"); return }
        val chars = cm.getCameraCharacteristics(id)
        val q = BgVideo.quality(this, wanted)
        bitRate = BgVideo.bitRate(this, q, wanted)
        size = pickSize(chars.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)?.getOutputSizes(MediaRecorder::class.java), q.shortSide)
        val sensor = chars.get(CameraCharacteristics.SENSOR_ORIENTATION) ?: 90
        // the sensor's own angle is right for a phone held upright; landscape turns the picture a quarter back
        orientation = if (BgVideo.orientation(this, wanted) == "landscape") (sensor + if (front) 90 else 270) % 360 else sensor
        surface = MediaCodec.createPersistentInputSurface()
        if (!startRecorder()) return
        try {
            cm.openCamera(id, object : CameraDevice.StateCallback() {
                override fun onOpened(device: CameraDevice) { camera = device; startSession(device) }
                override fun onDisconnected(device: CameraDevice) { device.close(); camera = null; finish(BgVideo.STATE_ERROR, getString(R.string.bgvideo_camera_busy), "camera-busy") }
                override fun onError(device: CameraDevice, error: Int) { device.close(); camera = null; finish(BgVideo.STATE_ERROR, getString(R.string.bgvideo_camera_busy), "camera-busy") }
            }, handler)
        } catch (e: Exception) {
            finish(BgVideo.STATE_ERROR, getString(R.string.bgvideo_failed, e.message ?: e.javaClass.simpleName))
        }
    }

    @Suppress("DEPRECATION") // createCaptureSession(List<Surface>, …) is the simple form and still supported
    private fun startSession(device: CameraDevice) {
        val target = surface ?: return
        try {
            device.createCaptureSession(listOf(target), object : CameraCaptureSession.StateCallback() {
                override fun onConfigured(s: CameraCaptureSession) {
                    session = s
                    try {
                        val req = device.createCaptureRequest(CameraDevice.TEMPLATE_RECORD).apply {
                            addTarget(target)
                            set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, Range(fps, fps))
                            set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_VIDEO)
                        }.build()
                        s.setRepeatingRequest(req, null, handler)
                        recording()
                    } catch (e: Exception) {
                        finish(BgVideo.STATE_ERROR, getString(R.string.bgvideo_failed, e.message ?: e.javaClass.simpleName))
                    }
                }
                override fun onConfigureFailed(s: CameraCaptureSession) {
                    finish(BgVideo.STATE_ERROR, getString(R.string.bgvideo_failed, "the camera refused the recording size ${size.width}×${size.height}"))
                }
            }, handler)
        } catch (e: Exception) {
            finish(BgVideo.STATE_ERROR, getString(R.string.bgvideo_failed, e.message ?: e.javaClass.simpleName))
        }
    }

    /** Camera running and the first part started: wake lock, notification, state, part timer. */
    private fun recording() {
        val pm = getSystemService(PowerManager::class.java)
        wake = runCatching { pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "phoneconnect:bg-video").apply { setReferenceCounted(false); acquire() } }.getOrNull()
        BgVideo.running = true
        BgVideo.since = startedAt
        BgVideo.broadcast(this, BgVideo.STATE_RECORDING, if (audio || !BgVideo.recordMic(this)) "" else getString(R.string.bgvideo_no_mic), BgVideo.file)
        handler.postDelayed(rotate, partMs)
    }

    /** A MediaRecorder on the persistent surface writing part [part]; false (and finished with the reason) when it fails. */
    @SuppressLint("MissingPermission")
    private fun startRecorder(): Boolean {
        val file = File(BgVideo.recordingsDir(this), BgVideo.fileName(startedAt, part))
        val r = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) MediaRecorder(this) else @Suppress("DEPRECATION") MediaRecorder()
        return try {
            if (audio) r.setAudioSource(MediaRecorder.AudioSource.CAMCORDER)
            r.setVideoSource(MediaRecorder.VideoSource.SURFACE)
            r.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            r.setOutputFile(file.absolutePath)
            r.setVideoEncoder(MediaRecorder.VideoEncoder.H264)
            r.setVideoEncodingBitRate(bitRate)
            r.setVideoFrameRate(fps)
            r.setVideoSize(size.width, size.height)
            if (audio) {
                r.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
                r.setAudioEncodingBitRate(128_000)
                r.setAudioSamplingRate(48_000)
            }
            r.setOrientationHint(orientation)
            r.setInputSurface(surface!!)
            r.prepare()
            r.start()
            recorder = r
            BgVideo.file = file.absolutePath
            true
        } catch (e: Exception) {
            r.release()
            file.delete()
            finish(BgVideo.STATE_ERROR, getString(R.string.bgvideo_failed, e.message ?: e.javaClass.simpleName))
            false
        }
    }

    /** Close the running part and start the next one on the same surface; the camera keeps running. */
    private fun nextPart() {
        if (stopping) return
        closeRecorder()
        part++
        if (!startRecorder()) return
        notify(note())
        BgVideo.broadcast(this, BgVideo.STATE_RECORDING, "", BgVideo.file)
        handler.postDelayed(rotate, partMs)
    }

    private fun closeRecorder() {
        val r = recorder ?: return
        recorder = null
        val ok = runCatching { r.stop() }.isSuccess
        r.release()
        if (!ok) File(BgVideo.file).takeIf { it.length() == 0L }?.delete() // stop() throws when nothing was recorded
    }

    /** Stop everything (recorder thread only) and say why; [state] is stopped or error. */
    private fun finish(state: String, reason: String, word: String = "") {
        if (stopping) return
        stopping = true
        active = false
        handler.removeCallbacks(rotate)
        runCatching { session?.stopRepeating() }
        closeRecorder()
        runCatching { session?.close() }; session = null
        runCatching { camera?.close() }; camera = null
        surface?.release(); surface = null
        runCatching { wake?.release() }; wake = null
        val last = BgVideo.file
        BgVideo.running = false
        BgVideo.since = 0L
        BgVideo.file = ""
        BgVideo.broadcast(this, state, reason, last, word)
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        if (!stopping) {
            // Android or the user killed the service: close the part cleanly on the recorder thread before it quits.
            val done = java.util.concurrent.CountDownLatch(1)
            handler.post { finish(BgVideo.STATE_STOPPED, ""); done.countDown() }
            runCatching { done.await(3, java.util.concurrent.TimeUnit.SECONDS) }
        }
        thread.quitSafely()
        super.onDestroy()
    }

    private fun channel() {
        val nm = getSystemService(NotificationManager::class.java) ?: return
        nm.createNotificationChannel(NotificationChannel(CHANNEL, getString(R.string.bgvideo_channel), NotificationManager.IMPORTANCE_LOW))
    }

    private fun notify(n: android.app.Notification) {
        runCatching { getSystemService(NotificationManager::class.java)?.notify(NOTE, n) }
    }

    /** Ongoing: the chronometer counts the time since the recording started; Stop ends it. */
    private fun note(): android.app.Notification {
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val stop = PendingIntent.getService(this, NOTE, Intent(this, BackgroundVideoService::class.java).setAction(BgVideo.ACTION_STOP), flags)
        val open = PendingIntent.getActivity(this, NOTE, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), flags)
        val text = getString(if (front) R.string.bgvideo_text_front else R.string.bgvideo_text_back, part)
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.presence_video_online)
            .setContentTitle(getString(R.string.bgvideo_title)).setContentText(text)
            .setWhen(startedAt).setShowWhen(true).setUsesChronometer(true)
            .setOngoing(true).setOnlyAlertOnce(true).setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(open)
            .addAction(android.R.drawable.ic_media_pause, getString(R.string.bgvideo_stop), stop)
            .build()
    }

    companion object {
        private const val CHANNEL = "phone-connect.bgvideo"
        private const val NOTE = 7322 // its own id: call record uses 7321, and both may show at once

        /** The 16:9 size whose short side is [shortSide] (else the largest under it); never above 3840 wide. */
        fun pickSize(sizes: Array<Size>?, shortSide: Int): Size {
            val all = sizes?.filter { maxOf(it.width, it.height) <= 3840 }.orEmpty()
            if (all.isEmpty()) return Size(1920, 1080)
            fun short(s: Size) = minOf(s.width, s.height)
            fun wide(s: Size) = maxOf(s.width, s.height) * 9 == short(s) * 16
            return all.firstOrNull { wide(it) && short(it) == shortSide }
                ?: all.filter { short(it) <= shortSide }.sortedWith(compareBy<Size>({ wide(it) }, { it.width * it.height })).lastOrNull()
                ?: all.minBy { it.width * it.height }
        }
    }
}
