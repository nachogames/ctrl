package expo.modules.t3voicetranscription

import kotlin.math.PI
import kotlin.math.sin
import org.junit.Assert.assertEquals
import org.junit.Test

class SmartTurnFeaturesTest {
  /** Values from packages/shared/src/smartTurnFeatures.ts for the same signal; the two must agree. */
  @Test fun matchesTheSharedTypeScriptFeatures() {
    val audio = FloatArray(48000) { i ->
      (0.3 * sin(2 * PI * 220 * i / 16000) + 0.1 * sin(2 * PI * 1800 * i / 16000) +
        0.05 * (((i * 7919) % 1000) / 1000.0 - 0.5)).toFloat()
    }
    val features = SmartTurnFeatures.compute(audio)
    val expected = mapOf(
      0 to -0.2666313350200653,
      799 to 0.9333034753799438,
      8500 to 1.101354718208313,
      32650 to 1.2280899286270142,
      63999 to 0.5430655479431152,
      16700 to 0.4360809326171875,
      48300 to -0.2666313350200653
    )
    for ((index, value) in expected) assertEquals("feature $index", value, features[index].toDouble(), 1e-4)
    assertEquals(2014.5042811334133, features.sumOf { it.toDouble() }, 0.5)
  }
}
