package style.anime.player

import android.content.Context
import android.util.AttributeSet
import android.media.MediaPlayer
import android.widget.VideoView

class AnimePlayerView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null
) : VideoView(context, attrs) {

    private var mediaPlayer: MediaPlayer? = null

    val playerInstance: MediaPlayer?
        get() = mediaPlayer

    fun setPlayer(mp: MediaPlayer?) {
        if (mediaPlayer != null) {
            mediaPlayer?.release()
        }
        mediaPlayer = mp
        mp?.let {
            mp.setOnPreparedListener { mp ->
                mp.start()
            }
            mp.setOnCompletionListener { mp ->
                mp.seekTo(0)
                mp.start()
            }
        }
    }

    override fun onDetachedFromWindow() {
        super.onDetachedFromWindow()
        mediaPlayer?.let {
            it.stop()
            it.release()
        }
        mediaPlayer = null
    }
}
