package style.anime.player

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import style.anime.data.HistoryDatabase
import style.anime.data.HistoryItem
import kotlinx.coroutines.GlobalScope
import kotlinx.coroutines.launch

class PlaybackTracker(private val context: Context) {

    private val db = HistoryDatabase.getInstance(context)

    fun saveProgress(animeUrl: String, episodeUrl: String, position: Long, duration: Long) {
        val title = "Unknown"
        val entry = HistoryItem(
            url = episodeUrl,
            title = title,
            poster = null,
            latestEpisode = episodeUrl,
            completed = false,
            position = position.toInt(),
            duration = duration.toInt()
        )
        android.os.Handler(android.os.Looper.getMainLooper()).post {
            kotlinx.coroutines.GlobalScope.launch {
                db.historyDao().update(entry)
            }
        }
    }

    fun loadProgress(animeUrl: String, episodeUrl: String): Pair<Int, Int> {
        val entry = db.historyDao().getByUrl(episodeUrl) ?: return Pair(0, 0)
        return Pair(entry.position, entry.duration)
    }

    fun addHistory(animeTitle: String, poster: String?, episodeUrl: String) {
        val entry = HistoryItem(
            url = episodeUrl,
            title = animeTitle,
            poster = poster,
            latestEpisode = episodeUrl,
            completed = false,
            position = 0,
            duration = 0
        )
        android.os.Handler(android.os.Looper.getMainLooper()).post {
            kotlinx.coroutines.GlobalScope.launch {
                db.historyDao().insert(entry)
            }
        }
    }

    fun completeEpisode(episodeUrl: String) {
        android.os.Handler(android.os.Looper.getMainLooper()).post {
            kotlinx.coroutines.GlobalScope.launch {
                db.historyDao().setCompleted(episodeUrl, true)
            }
        }
    }

    fun getHistory(): List<HistoryItem> {
        return db.historyDao().getAll()
    }
}
