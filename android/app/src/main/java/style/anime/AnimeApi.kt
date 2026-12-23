package style.anime

import retrofit2.Call
import retrofit2.http.*

data class Anime(val title: String, val url: String, val poster: String)
data class Episode(val title: String, val name: String, val url: String, val id: String?, val hash: String?, val source: String?)
data class StreamResult(val link: String)
data class HistoryItem(val title: String, val url: String, val poster: String, val latestEpisode: String, val completed: Boolean)
data class HistorySyncRequest(val entries: List<HistoryItem>)
data class CompletedBody(val completed: Boolean)

interface AnimeApi {
    @GET("search")
    fun search(@Query("q") q: String): Call<List<Anime>>

    @GET("episodes/{animeUrl}")
    fun episodes(@Path("animeUrl") animeUrl: String): Call<List<Episode>>

    @GET("stream/{episodeUrl}")
    fun stream(@Path("episodeUrl") episodeUrl: String): Call<StreamResult>

    @GET("history")
    fun history(): Call<List<HistoryItem>>

    @POST("history")
    fun postHistory(@Body request: HistorySyncRequest): Call<List<HistoryItem>>

    @POST("history/{url}")
    fun setHistoryCompleted(@Path("url") url: String, @Body body: CompletedBody): Call<HistoryItem>
}
