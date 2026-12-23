package style.anime.data

import androidx.room.Dao
import androidx.room.Delete
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Update

@Dao
interface HistoryDao {
    @Query("SELECT * FROM history ORDER BY url DESC")
    fun getAll(): List<HistoryItem>

    @Query("SELECT * FROM history WHERE url = :url")
    fun getByUrl(url: String): HistoryItem?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insert(item: HistoryItem)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertAll(items: List<HistoryItem>)

    @Update
    suspend fun update(item: HistoryItem)

    @Delete
    suspend fun delete(item: HistoryItem)

    @Query("DELETE FROM history WHERE url = :url")
    suspend fun deleteByUrl(url: String)

    @Query("UPDATE history SET completed = :completed WHERE url = :url")
    suspend fun setCompleted(url: String, completed: Boolean)

    @Query("UPDATE history SET position = :position, duration = :duration WHERE url = :url")
    suspend fun setProgress(url: String, position: Int, duration: Int)
}
