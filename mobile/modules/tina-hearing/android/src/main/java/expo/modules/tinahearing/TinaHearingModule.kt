package expo.modules.tinahearing

import com.k2fsa.sherpa.onnx.FeatureConfig
import com.k2fsa.sherpa.onnx.OfflineModelConfig
import com.k2fsa.sherpa.onnx.OfflineNemoEncDecCtcModelConfig
import com.k2fsa.sherpa.onnx.OfflineRecognizer
import com.k2fsa.sherpa.onnx.OfflineRecognizerConfig
import com.k2fsa.sherpa.onnx.SileroVadModelConfig
import com.k2fsa.sherpa.onnx.SpeakerEmbeddingExtractor
import com.k2fsa.sherpa.onnx.SpeakerEmbeddingExtractorConfig
import com.k2fsa.sherpa.onnx.Vad
import com.k2fsa.sherpa.onnx.VadModelConfig
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import expo.modules.kotlin.modules.ModuleDefinition
import android.content.Context
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.AudioEffect
import android.media.audiofx.AutomaticGainControl
import android.media.audiofx.NoiseSuppressor
import java.nio.ByteBuffer
import java.nio.ByteOrder

// Speech -> text in Hindi on the phone: AI4Bharat's IndicConformer (a NeMo CTC model, ~120M parameters) run by
// sherpa-onnx. The app records the caller (react-native-audio-api) and decides when a sentence is over; this
// module turns the audio of one sentence into text. One recognizer, one sentence at a time.
// Is someone talking? Silero VAD (a small neural network, in sherpa-onnx too): loudness alone failed on the
// phone, a voice from the loudspeaker was only 2-3x the room's noise (a fan, people talking nearby).
class TinaHearingModule : Module() {
  private var recognizer: OfflineRecognizer? = null
  private val lock = Any()
  private var vad: Vad? = null
  private var pending = FloatArray(0)          // samples not yet a whole VAD window
  private val vadLock = Any()
  private val mic = Mic()
  private var speaker: SpeakerEmbeddingExtractor? = null     // whose voice is it (the voice lock)
  private val speakerLock = Any()

  override fun definition() = ModuleDefinition {
    Name("TinaHearing")

    /** Loads the model (a few hundred ms); returns the time it took in ms. */
    AsyncFunction("load") { model: String, tokens: String, threads: Int ->
      synchronized(lock) {
        val t0 = System.currentTimeMillis()
        recognizer?.release()
        recognizer = OfflineRecognizer(
          null,
          OfflineRecognizerConfig(
            featConfig = FeatureConfig(sampleRate = 16000, featureDim = 80),
            modelConfig = OfflineModelConfig(
              nemo = OfflineNemoEncDecCtcModelConfig(model = model),
              tokens = tokens,
              numThreads = threads,
              provider = "cpu",
              debug = false,
            ),
            decodingMethod = "greedy_search",
          ),
        )
        System.currentTimeMillis() - t0
      }
    }

    /** Audio -> text. `pcm`: 32-bit float samples, little-endian bytes (a Float32Array's buffer: far faster to
     *  pass than a list of numbers). On its own thread: Expo runs every AsyncFunction on ONE shared thread, and a
     *  0.5 s transcription held up the voice detector and the mic reads behind it (the end of a sentence was
     *  noticed seconds late). */
    AsyncFunction("transcribe") Coroutine { pcm: ByteArray, sampleRate: Int ->
      withContext(Dispatchers.Default) { synchronized(lock) {
        val r = recognizer ?: throw IllegalStateException("The Hindi hearing model isn't loaded")
        val samples = FloatArray(pcm.size / 4)
        ByteBuffer.wrap(pcm).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer().get(samples)
        val t0 = System.currentTimeMillis()
        val stream = r.createStream()
        try {
          stream.acceptWaveform(samples, sampleRate)
          r.decode(stream)
          mapOf("text" to r.getResult(stream).text.trim(), "ms" to (System.currentTimeMillis() - t0))
        } finally {
          stream.release()
        }
      } }
    }

    AsyncFunction("loadVad") { model: String ->
      synchronized(vadLock) {
        vad?.release()
        vad = Vad(null, VadModelConfig(
          sileroVadModelConfig = SileroVadModelConfig(model = model, threshold = 0.5f, minSilenceDuration = 0.25f,
                                                      minSpeechDuration = 0.25f, windowSize = WINDOW),
          sampleRate = 16000,
          numThreads = 1,
        ))
        pending = FloatArray(0)
      }
    }

    /** A new sentence: forget the last one (the VAD keeps state between windows). */
    AsyncFunction("resetVad") {
      synchronized(vadLock) { vad?.reset(); pending = FloatArray(0) }
    }

    /** The highest speech probability (0..1) in these samples (16 kHz, float, little-endian bytes). */
    AsyncFunction("speech") { pcm: ByteArray ->
      synchronized(vadLock) {
        val v = vad ?: throw IllegalStateException("The voice detector isn't loaded")
        val fresh = FloatArray(pcm.size / 4)
        ByteBuffer.wrap(pcm).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer().get(fresh)
        val all = pending + fresh
        var best = 0f
        var at = 0
        while (at + WINDOW <= all.size) {
          best = maxOf(best, v.compute(all.copyOfRange(at, at + WINDOW)))
          at += WINDOW
        }
        pending = all.copyOfRange(at, all.size)
        best
      }
    }

    /** The call's microphone, open for the whole call (no gap after Tina speaks: a quick answer was lost while
     *  the old recorder started again). source "voice": Android's call processing (echo canceller: Tina's own
     *  voice out of the mic; noise suppressor), like a phone call. "mic": the raw microphone. Returns what's on. */
    AsyncFunction("micStart") { source: String, effects: Boolean, callMode: Boolean ->
      val context = appContext.reactContext
      val audio = context?.getSystemService(Context.AUDIO_SERVICE) as AudioManager?
      if (callMode) audio?.mode = AudioManager.MODE_IN_COMMUNICATION
      mic.start(if (source == "voice") MediaRecorder.AudioSource.VOICE_COMMUNICATION
                else if (source == "recognition") MediaRecorder.AudioSource.VOICE_RECOGNITION
                else MediaRecorder.AudioSource.MIC, effects)
    }

    AsyncFunction("micStop") {
      mic.stop()
      val audio = appContext.reactContext?.getSystemService(Context.AUDIO_SERVICE) as AudioManager?
      if (audio?.mode == AudioManager.MODE_IN_COMMUNICATION) audio.mode = AudioManager.MODE_NORMAL
    }

    /** A call is on: it goes on in the background (CallService.kt: "Tina is on a call"); off: the call ended.
     *  Every call, Hindi or English. A phone that refuses it still has the call on screen. */
    AsyncFunction("keepCallAlive") { on: Boolean ->
      val context = appContext.reactContext ?: return@AsyncFunction false
      val intent = android.content.Intent(context, CallService::class.java)
      runCatching {
        if (!on) context.stopService(intent)
        else if (android.os.Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent) else context.startService(intent)
        true
      }.getOrDefault(false)
    }

    /** One call's log as a file in the app's external folder (Android/data/<app>/files/call-logs: readable over
     *  USB from a release build too, unlike the app's private files); only the last `keep` are kept */
    AsyncFunction("saveCallLog") { name: String, text: String, keep: Int ->
      val dir = java.io.File(appContext.reactContext?.getExternalFilesDir(null) ?: return@AsyncFunction "", "call-logs")
      dir.mkdirs()
      java.io.File(dir, name).writeText(text)
      dir.listFiles()?.sortedBy { it.name }?.dropLast(keep)?.forEach { it.delete() }
      dir.path
    }

    /** Where the recording is now: samples since micStart (a position to read from later) */
    Function("micNow") { mic.written.toDouble() }

    /** The samples from position `from` to now (at most the last 30 s): float32 little-endian bytes, and the
     *  position they start at (later than `from` if that was already overwritten). */
    AsyncFunction("micRead") { from: Double ->
      val (at, samples) = mic.read(from.toLong())
      val bytes = ByteBuffer.allocate(samples.size * 4).order(ByteOrder.LITTLE_ENDIAN)
      bytes.asFloatBuffer().put(samples)
      mapOf("at" to at.toDouble(), "pcm" to bytes.array())
    }

    /** The voice lock's model: 3D-Speaker CAM++ (a voice -> 192 numbers; the same person gives close numbers) */
    AsyncFunction("loadSpeaker") Coroutine { model: String ->
      withContext(Dispatchers.Default) { synchronized(speakerLock) {
        speaker?.release()
        speaker = SpeakerEmbeddingExtractor(null, SpeakerEmbeddingExtractorConfig(model = model, numThreads = 1))
        speaker!!.dim()
      } }
    }

    /** The voiceprint of this audio (16 kHz float, little-endian bytes) */
    AsyncFunction("voiceprint") Coroutine { pcm: ByteArray ->
      withContext(Dispatchers.Default) { synchronized(speakerLock) {
        val x = speaker ?: throw IllegalStateException("The voice lock model isn't loaded")
        val samples = FloatArray(pcm.size / 4)
        ByteBuffer.wrap(pcm).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer().get(samples)
        val stream = x.createStream()
        try {
          stream.acceptWaveform(samples, 16000)
          stream.inputFinished()
          if (!x.isReady(stream)) FloatArray(0).toList() else x.compute(stream).toList()
        } finally { stream.release() }
      } }
    }

    AsyncFunction("release") {
      synchronized(lock) {
        recognizer?.release()
        recognizer = null
      }
    }

    OnDestroy {
      mic.stop()
      appContext.reactContext?.let { runCatching { it.stopService(android.content.Intent(it, CallService::class.java)) } }
      synchronized(lock) { recognizer?.release(); recognizer = null }
      synchronized(vadLock) { vad?.release(); vad = null }
      synchronized(speakerLock) { speaker?.release(); speaker = null }
    }
  }

  companion object {
    const val WINDOW = 512                     // Silero's window at 16 kHz: 32 ms
  }
}

/** AudioRecord on its own thread into a ring buffer (30 s at 16 kHz). */
class Mic {
  private val ring = FloatArray(RATE * 30)
  @Volatile var written = 0L
  private var record: AudioRecord? = null
  private var thread: Thread? = null
  private val effects = mutableListOf<AudioEffect>()
  @Volatile private var running = false

  @Synchronized fun start(source: Int, withEffects: Boolean): Map<String, Any> {
    stop()
    val min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_FLOAT)
    val r = AudioRecord(source, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_FLOAT, maxOf(min, RATE / 5 * 4))
    if (r.state != AudioRecord.STATE_INITIALIZED) { r.release(); throw IllegalStateException("The microphone didn't open") }
    val on = mutableListOf<String>()
    if (withEffects) {
      if (AcousticEchoCanceler.isAvailable()) AcousticEchoCanceler.create(r.audioSessionId)?.let { it.enabled = true; effects += it; if (it.enabled) on += "echo canceller" }
      if (NoiseSuppressor.isAvailable()) NoiseSuppressor.create(r.audioSessionId)?.let { it.enabled = true; effects += it; if (it.enabled) on += "noise suppressor" }
      if (AutomaticGainControl.isAvailable()) AutomaticGainControl.create(r.audioSessionId)?.let { it.enabled = false; effects += it }
    }
    record = r
    written = 0
    running = true
    r.startRecording()
    thread = Thread({
      val buf = FloatArray(RATE / 50)          // 20 ms reads
      while (running) {
        val n = r.read(buf, 0, buf.size, AudioRecord.READ_BLOCKING)
        if (n <= 0) { if (n < 0) Thread.sleep(10); continue }
        synchronized(ring) {
          for (i in 0 until n) ring[((written + i) % ring.size).toInt()] = buf[i]
          written += n
        }
      }
    }, "tina-mic").also { it.start() }
    return mapOf("rate" to RATE, "source" to source, "effects" to on)
  }

  fun read(from: Long): Pair<Long, FloatArray> = synchronized(ring) {
    val start = maxOf(from, written - ring.size, 0L)
    val out = FloatArray(maxOf(0L, written - start).toInt())
    for (i in out.indices) out[i] = ring[((start + i) % ring.size).toInt()]
    start to out
  }

  @Synchronized fun stop() {
    running = false
    thread?.join(500)
    thread = null
    effects.forEach { runCatching { it.release() } }
    effects.clear()
    record?.let { runCatching { it.stop() }; it.release() }
    record = null
  }

  companion object { const val RATE = 16000 }
}
