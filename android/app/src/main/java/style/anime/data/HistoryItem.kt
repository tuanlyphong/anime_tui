package style.anime.data

import androidx.room.Entity
import androidx.room.PrimaryKey

@Entity(tableName = "history")
data class HistoryItem(
    @PrimaryKey val url: String,
    val title: String,
    val poster: String?,
    val latestEpisode: String,
    val completed: Boolean = false,
    val position: Int = 0,
    val duration: Int = 0
)
