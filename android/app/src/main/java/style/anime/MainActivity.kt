package style.anime

import android.media.MediaPlayer
import android.net.Uri
import android.os.Bundle
import android.view.inputmethod.EditorInfo
import android.view.View
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.bumptech.glide.Glide
import style.anime.api.Anime
import style.anime.api.AnimeApi
import style.anime.api.Episode
import style.anime.api.StreamResult
import style.anime.data.HistoryItem
import style.anime.data.HistoryDatabase
import style.anime.player.AnimePlayerView
import style.anime.player.PlaybackTracker
import retrofit2.Call
import retrofit2.Callback
import retrofit2.Response
import retrofit2.Retrofit
import retrofit2.converter.gson.GsonConverterFactory

const val BASE_URL = "http://192.168.1.29:8787/api/"

class MainActivity : AppCompatActivity() {

    private lateinit var searchInput: EditText
    private lateinit var resultsList: RecyclerView
    private lateinit var episodeList: RecyclerView
    private lateinit var sectionHeader: TextView
    private lateinit var mainLayout: LinearLayout
    private lateinit var playerView: AnimePlayerView
    private lateinit var posterImage: ImageView
    private lateinit var historyLayout: RecyclerView
    private lateinit var completedLayout: RecyclerView
    private lateinit var historyTitle: TextView
    private lateinit var completedTitle: TextView

    private val api: AnimeApi by lazy {
        Retrofit.Builder()
            .baseUrl(BASE_URL)
            .addConverterFactory(GsonConverterFactory.create())
            .build()
            .create(AnimeApi::class.java)
    }

    private var currentAnimeUrl: String? = null
    private var currentEpisodeUrl: String? = null
    private var currentAnimeTitle: String? = null
    private var isPlaying = false

    private var resultAdapter: AnimeAdapter? = null
    private var episodeAdapter: EpisodeAdapter? = null
    private var historyAdapter: HistoryAdapter? = null
    private var completedAdapter: CompletedAdapter? = null

    private val playbackTracker by lazy { PlaybackTracker(this) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        searchInput = findViewById(R.id.search_input)
        resultsList = findViewById(R.id.results_list)
        episodeList = findViewById(R.id.episode_list)
        sectionHeader = findViewById(R.id.section_header)
        mainLayout = findViewById(R.id.main_layout)
        playerView = findViewById(R.id.player_view)
        posterImage = findViewById(R.id.poster_image)
        historyLayout = findViewById(R.id.history_layout) as RecyclerView
        completedLayout = findViewById(R.id.completed_layout) as RecyclerView
        historyTitle = findViewById(R.id.history_title)
        completedTitle = findViewById(R.id.completed_title)

        historyAdapter = HistoryAdapter { url, title, poster ->
            loadEpisodes(url, title, poster)
        }
        historyLayout.layoutManager = LinearLayoutManager(this)
        historyLayout.adapter = historyAdapter
        completedAdapter = CompletedAdapter()
        completedLayout.layoutManager = LinearLayoutManager(this)
        completedLayout.adapter = completedAdapter

        searchInput.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_SEARCH) {
                search()
                true
            } else true
        }

        loadHistory()
        showSearchView()
    }

    private fun showSearchView() {
        mainLayout.removeAllViews()
        mainLayout.addView(resultsList)
        mainLayout.addView(episodeList)
        mainLayout.addView(sectionHeader)
    }

    private fun showHistoryView() {
        mainLayout.removeAllViews()
        mainLayout.addView(historyLayout)
    }

    private fun showCompletedView() {
        mainLayout.removeAllViews()
        mainLayout.addView(completedLayout)
    }

    private fun search() {
        val q = searchInput.text.toString().trim()
        if (q.isEmpty()) {
            Toast.makeText(this, "Enter a search term", Toast.LENGTH_SHORT).show()
            return
        }
        api.search(q).enqueue(object : Callback<List<Anime>> {
            override fun onResponse(call: Call<List<Anime>>, response: Response<List<Anime>>) {
                if (response.isSuccessful) {
                    resultAdapter?.submitList(response.body() ?: emptyList())
                    resultsList.visibility = View.VISIBLE
                    episodeList.visibility = View.GONE
                    sectionHeader.text = "SEARCH RESULTS"
                } else {
                    Toast.makeText(
                        this@MainActivity,
                        "Search failed (${response.code()})",
                        Toast.LENGTH_SHORT
                    ).show()
                }
            }

            override fun onFailure(call: Call<List<Anime>>, t: Throwable) {
                Toast.makeText(this@MainActivity, "Search failed: ${t.message}", Toast.LENGTH_SHORT).show()
            }
        })
    }

    private fun loadEpisodes(url: String, title: String, poster: String?) {
        currentAnimeUrl = url
        currentAnimeTitle = title
        api.episodes(url).enqueue(object : Callback<List<Episode>> {
            override fun onResponse(call: Call<List<Episode>>, response: Response<List<Episode>>) {
                if (response.isSuccessful) {
                    episodeAdapter?.submitList(response.body() ?: emptyList())
                    resultsList.visibility = View.GONE
                    episodeList.visibility = View.VISIBLE
                    sectionHeader.text = "$title — ${getText(R.string.section_episodes)}"
                    loadPoster(poster)
                } else {
                    Toast.makeText(this@MainActivity, "Episodes failed (${response.code()})", Toast.LENGTH_SHORT).show()
                }
            }

            override fun onFailure(call: Call<List<Episode>>, t: Throwable) {
                Toast.makeText(this@MainActivity, "Failed to load episodes: ${t.message}", Toast.LENGTH_SHORT).show()
            }
        })
    }

    private fun loadPoster(posterUrl: String?) {
        if (posterUrl == null) return
        Glide.with(this)
            .load(posterUrl)
            .into(posterImage)
    }

    private fun startPlayback(streamUrl: String, animeTitle: String, episodeUrl: String) {
        isPlaying = true
        playerView.visibility = View.VISIBLE
        mainLayout.removeView(resultsList)
        mainLayout.removeView(episodeList)
        mainLayout.addView(playerView)

        val player = MediaPlayer()
        playerView.setPlayer(player)

        player.setDataSource(streamUrl)
        player.prepare()
        player.start()

        playbackTracker.addHistory(animeTitle, "Poster", episodeUrl)
    }

    private fun loadHistory() {
        api.history().enqueue(object : retrofit2.Callback<List<style.anime.api.HistoryItem>> {
            override fun onResponse(call: retrofit2.Call<List<style.anime.api.HistoryItem>>, response: retrofit2.Response<List<style.anime.api.HistoryItem>>) {
                if (response.isSuccessful) {
                    val items = response.body() ?: emptyList()
                    for (item in items) {
                        playbackTracker.addHistory(item.title, item.poster, item.url)
                    }
                    updateHistoryViews()
                }
            }

            override fun onFailure(call: retrofit2.Call<List<style.anime.api.HistoryItem>>, t: Throwable) {
                // Backend unreachable; history will fall back to local storage
            }
        })
    }

    private fun updateHistoryViews() {
        val history = playbackTracker.getHistory()
        historyAdapter?.submitList(history.filter { !it.completed })
        completedAdapter?.submitList(history.filter { it.completed })
        historyTitle.text = "History (${history.filter { !it.completed }.size})"
        completedTitle.text = "Completed (${history.filter { it.completed }.size})"
    }

    override fun onStop() {
        super.onStop()
        isPlaying = false
        playerView.playerInstance?.let { player ->
            val pos = player.currentPosition
            val dur = player.duration
            playbackTracker.saveProgress(
                currentAnimeUrl ?: "",
                currentEpisodeUrl ?: "",
                pos.toLong(),
                dur.toLong()
            )
            player.pause()
        }
    }

    private inner class AnimeAdapter(
        private val onPlay: (Anime) -> Unit
    ) : RecyclerView.Adapter<AnimeAdapter.Holder>() {

        private var items = emptyList<Anime>()

        fun submitList(list: List<Anime>) {
            items = list
            notifyDataSetChanged()
        }

        override fun onCreateViewHolder(parent: android.view.ViewGroup, viewType: Int): Holder {
            val view = android.view.LayoutInflater.from(parent.context)
                .inflate(R.layout.item_anime, parent, false)
            return Holder(view)
        }

        override fun onBindViewHolder(holder: Holder, position: Int) {
            holder.bind(items[position])
        }

        override fun getItemCount(): Int = items.size

        inner class Holder(itemView: android.view.View) : RecyclerView.ViewHolder(itemView) {
            private val title: TextView = itemView.findViewById(R.id.title)
            private val play: ImageView = itemView.findViewById(R.id.play)
            private val poster: ImageView = itemView.findViewById(R.id.poster_image)

            fun bind(anime: Anime) {
                title.text = anime.title
                play.setOnClickListener { onPlay(anime) }
                if (anime.poster != null) {
                    Glide.with(itemView.context)
                        .load(anime.poster)
                        .into(poster)
                }
            }
        }
    }

    private inner class EpisodeAdapter(
        private val onPlay: (Episode) -> Unit
    ) : RecyclerView.Adapter<EpisodeAdapter.Holder>() {

        private var items = emptyList<Episode>()

        fun submitList(list: List<Episode>) {
            items = list
            notifyDataSetChanged()
        }

        override fun onCreateViewHolder(parent: android.view.ViewGroup, viewType: Int): Holder {
            val view = android.view.LayoutInflater.from(parent.context)
                .inflate(R.layout.item_episode, parent, false)
            return Holder(view)
        }

        override fun onBindViewHolder(holder: Holder, position: Int) {
            holder.bind(items[position])
        }

        override fun getItemCount(): Int = items.size

        inner class Holder(itemView: android.view.View) : RecyclerView.ViewHolder(itemView) {
            private val epNumber: TextView = itemView.findViewById(R.id.ep_number)
            private val title: TextView = itemView.findViewById(R.id.title)
            private val source: TextView = itemView.findViewById(R.id.source)
            private val poster: ImageView = itemView.findViewById(R.id.poster_image)

            fun bind(episode: Episode) {
                epNumber.text = episode.id ?: getString(R.string.loading)
                title.text = episode.title
                source.text = episode.source ?: ""
                if (episode.id != null) {
                    Glide.with(itemView.context)
                        .load(episode.id)
                        .into(poster)
                }
                itemView.setOnClickListener { onPlay(episode) }
            }
        }
    }

    private inner class HistoryAdapter(
        private val onPlay: (String, String, String?) -> Unit
    ) : RecyclerView.Adapter<HistoryAdapter.Holder>() {

        private var items = emptyList<HistoryItem>()

        fun submitList(list: List<HistoryItem>) {
            items = list
            notifyDataSetChanged()
        }

        override fun onCreateViewHolder(parent: android.view.ViewGroup, viewType: Int): Holder {
            val view = android.view.LayoutInflater.from(parent.context)
                .inflate(R.layout.item_history, parent, false)
            return Holder(view)
        }

        override fun onBindViewHolder(holder: Holder, position: Int) {
            holder.bind(items[position])
        }

        override fun getItemCount(): Int = items.size

        inner class Holder(itemView: android.view.View) : RecyclerView.ViewHolder(itemView) {
            private val title: TextView = itemView.findViewById(R.id.title)
            private val epNumber: TextView = itemView.findViewById(R.id.ep_number)
            private val poster: ImageView = itemView.findViewById(R.id.poster_image)

            fun bind(item: HistoryItem) {
                title.text = item.title
                epNumber.text = item.latestEpisode
                if (item.poster != null) {
                    Glide.with(itemView.context)
                        .load(item.poster)
                        .into(poster)
                }
                itemView.setOnClickListener { onPlay(item.url, item.title, item.poster) }
            }
        }
    }

    private inner class CompletedAdapter :
        RecyclerView.Adapter<CompletedAdapter.Holder>() {

        private var items = emptyList<HistoryItem>()

        fun submitList(list: List<HistoryItem>) {
            items = list
            notifyDataSetChanged()
        }

        override fun onCreateViewHolder(parent: android.view.ViewGroup, viewType: Int): Holder {
            val view = android.view.LayoutInflater.from(parent.context)
                .inflate(R.layout.item_completed, parent, false)
            return Holder(view)
        }

        override fun onBindViewHolder(holder: Holder, position: Int) {
            holder.bind(items[position])
        }

        override fun getItemCount(): Int = items.size

        inner class Holder(itemView: android.view.View) : RecyclerView.ViewHolder(itemView) {
            private val title: TextView = itemView.findViewById(R.id.title)
            private val epNumber: TextView = itemView.findViewById(R.id.ep_number)

            fun bind(item: HistoryItem) {
                title.text = item.title
                epNumber.text = item.latestEpisode
                itemView.setOnClickListener { /* play completed episode */ }
            }
        }
    }
}
