package expo.modules.t3voicetranscription

import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Smart Turn's input, computed natively: the same Whisper log-mel features as
 * packages/shared/src/smartTurnFeatures.ts (keep the two in step). In JS on the
 * phone this took about 2 s per check; here it takes milliseconds.
 */
internal object SmartTurnFeatures {
  const val MEL_BINS = 80
  const val FRAMES = 800
  private const val SAMPLE_RATE = 16000
  private const val SAMPLES = FRAMES * 160
  private const val N_FFT = 400
  private const val HOP = 160
  private const val BINS = N_FFT / 2 + 1

  private const val MIN_LOG_HERTZ = 1000.0
  private const val MIN_LOG_MEL = 15.0
  private val LOG_STEP = 27 / ln(6.4)

  private fun hertzToMel(hertz: Double) =
    if (hertz >= MIN_LOG_HERTZ) MIN_LOG_MEL + ln(hertz / MIN_LOG_HERTZ) * LOG_STEP else 3 * hertz / 200

  private fun melToHertz(mel: Double) =
    if (mel >= MIN_LOG_MEL) MIN_LOG_HERTZ * exp((mel - MIN_LOG_MEL) / LOG_STEP) else 200 * mel / 3

  private val filters: FloatArray by lazy {
    val maxMel = hertzToMel(SAMPLE_RATE / 2.0)
    val edges = DoubleArray(MEL_BINS + 2) { melToHertz(maxMel * it / (MEL_BINS + 1)) }
    FloatArray(MEL_BINS * BINS).also { out ->
      for (mel in 0 until MEL_BINS) {
        val low = edges[mel]
        val center = edges[mel + 1]
        val high = edges[mel + 2]
        val norm = 2 / (high - low)
        for (bin in 0 until BINS) {
          val hertz = bin.toDouble() * SAMPLE_RATE / 2 / (BINS - 1)
          val weight = max(0.0, min((hertz - low) / (center - low), (high - hertz) / (high - center)))
          out[mel * BINS + bin] = (weight * norm).toFloat()
        }
      }
    }
  }

  /** Per mel filter, the [first, end) bins where it is non-zero. */
  private val spans: IntArray by lazy {
    IntArray(MEL_BINS * 2).also { out ->
      for (mel in 0 until MEL_BINS) {
        var first = BINS
        var end = 0
        for (bin in 0 until BINS) if (filters[mel * BINS + bin] != 0f) {
          first = min(first, bin)
          end = bin + 1
        }
        out[2 * mel] = min(first, end)
        out[2 * mel + 1] = end
      }
    }
  }

  private val window = DoubleArray(N_FFT) { 0.5 - 0.5 * cos(2 * PI * it / N_FFT) }

  private class Roots(n: Int) {
    val cos = DoubleArray(n) { cos(-2 * PI * it / n) }
    val sin = DoubleArray(n) { sin(-2 * PI * it / n) }
  }

  private val roots = HashMap<Int, Roots>()
  private fun rootsOf(n: Int) = roots.getOrPut(n) { Roots(n) }

  private val sumRe = DoubleArray(5)
  private val sumIm = DoubleArray(5)
  private val scratchRe = DoubleArray(N_FFT)
  private val scratchIm = DoubleArray(N_FFT)

  /** Mixed-radix FFT for 400 = 2^4 * 5^2 points, as in the TS version. */
  private fun fft(
    input: DoubleArray,
    offset: Int,
    stride: Int,
    n: Int,
    re: DoubleArray,
    im: DoubleArray,
    out: Int
  ) {
    if (n == 1) {
      re[out] = input[offset]
      im[out] = 0.0
      return
    }
    val radix = if (n % 2 == 0) 2 else 5
    val m = n / radix
    val table = rootsOf(n)
    for (r in 0 until radix) fft(input, offset + r * stride, stride * radix, m, re, im, out + r * m)
    for (k in 0 until m) {
      for (r in 0 until radix) {
        val c = table.cos[(r * k) % n]
        val s = table.sin[(r * k) % n]
        val a = re[out + r * m + k]
        val b = im[out + r * m + k]
        sumRe[r] = a * c - b * s
        sumIm[r] = a * s + b * c
      }
      for (q in 0 until radix) {
        var accRe = 0.0
        var accIm = 0.0
        for (r in 0 until radix) {
          val c = table.cos[(r * q * m) % n]
          val s = table.sin[(r * q * m) % n]
          accRe += sumRe[r] * c - sumIm[r] * s
          accIm += sumRe[r] * s + sumIm[r] * c
        }
        scratchRe[q * m + k] = accRe
        scratchIm[q * m + k] = accIm
      }
    }
    System.arraycopy(scratchRe, 0, re, out, n)
    System.arraycopy(scratchIm, 0, im, out, n)
  }

  /** 16-bit little-endian PCM, as RecentPcm.snapshot returns it. */
  fun fromPcm16(pcm: ByteArray): FloatArray {
    val shorts = ByteBuffer.wrap(pcm).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer()
    return FloatArray(shorts.remaining()) { shorts.get(it) / 32768f }
  }

  /** The last 8 s of `audio`, zero-padded at the start, as `[80 mel][800 frames]` row-major. */
  @Synchronized
  fun compute(audio: FloatArray): FloatArray {
    val samples = DoubleArray(SAMPLES)
    val tailStart = max(0, audio.size - SAMPLES)
    val tailLength = audio.size - tailStart
    for (i in 0 until tailLength) samples[SAMPLES - tailLength + i] = audio[tailStart + i].toDouble()
    var mean = 0.0
    for (s in samples) mean += s
    mean /= SAMPLES
    var variance = 0.0
    for (s in samples) variance += (s - mean) * (s - mean)
    variance /= SAMPLES
    val scale = 1 / sqrt(variance + 1e-7)
    for (i in samples.indices) samples[i] = (samples[i] - mean) * scale

    val half = N_FFT / 2
    val features = FloatArray(MEL_BINS * FRAMES)
    val frame = DoubleArray(N_FFT)
    val re = DoubleArray(N_FFT)
    val im = DoubleArray(N_FFT)
    val power = DoubleArray(BINS)
    var top = Float.NEGATIVE_INFINITY
    for (t in 0 until FRAMES) {
      val start = t * HOP - half
      for (n in 0 until N_FFT) {
        val index = start + n
        val reflected = when {
          index < 0 -> -index
          index >= SAMPLES -> 2 * (SAMPLES - 1) - index
          else -> index
        }
        frame[n] = samples[reflected] * window[n]
      }
      fft(frame, 0, 1, N_FFT, re, im, 0)
      for (bin in 0 until BINS) power[bin] = re[bin] * re[bin] + im[bin] * im[bin]
      for (mel in 0 until MEL_BINS) {
        var energy = 0.0
        val row = mel * BINS
        for (bin in spans[2 * mel] until spans[2 * mel + 1]) energy += filters[row + bin] * power[bin]
        // The TS version stores into a Float32Array before taking the max; match its rounding.
        val log = log10(max(energy, 1e-10)).toFloat()
        features[mel * FRAMES + t] = log
        if (log > top) top = log
      }
    }
    for (i in features.indices) features[i] = (max(features[i], top - 8) + 4) / 4
    return features
  }
}
