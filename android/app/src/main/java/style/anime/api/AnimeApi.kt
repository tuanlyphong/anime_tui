package style.anime.api

import retrofit2.Call
import retrofit2.http.*

data class Anime(
    val title: String,
    val url: String,
    val poster: String? = null
)

data class Episode(
    val id: String?,
    val title: String,
    val url: String,
    val source: String? = null
)

data class StreamResult(
    val link: String
)

data class HistorySyncRequest(
    val entries: List<HistoryItem>
)

data class HistoryItem(
    val url: String,
    val title: String,
    val poster: String? = null,
    val latestEpisode: String,
    val completed: Boolean = false
)

interface AnimeApi {
    @GET("api/search")
    fun search(@Query("q") query: String): Call<List<Anime>>

    @GET("api/episodes/{animeUrl}")
    fun episodes(@Path("animeUrl") animeUrl: String): Call<List<Episode>>

    @GET("api/stream/{episodeUrl}")
    fun stream(@Path("episodeUrl") episodeUrl: String): Call<StreamResult>

    @GET("api/history")
    fun history(): Call<List<HistoryItem>>

    @POST("api/history")
    fun postHistory(@Body request: HistorySyncRequest): Call<List<HistoryItem>>

    @POST("api/history/{url}")
    fun setHistoryCompleted(@Path("url") url: String, @Body body: Map<String, Boolean>): Call<Map<String, Boolean>>
}
