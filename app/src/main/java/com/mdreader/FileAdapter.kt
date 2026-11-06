package com.mdreader

import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import androidx.recyclerview.widget.DiffUtil
import androidx.recyclerview.widget.ListAdapter
import androidx.recyclerview.widget.RecyclerView

class FileAdapter(private val onClick: (DirEntry) -> Unit) :
    ListAdapter<DirEntry, FileAdapter.ViewHolder>(DiffCallback()) {

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): ViewHolder {
        val view = LayoutInflater.from(parent.context)
            .inflate(android.R.layout.simple_list_item_2, parent, false)
        return ViewHolder(view)
    }

    override fun onBindViewHolder(holder: ViewHolder, position: Int) {
        holder.bind(getItem(position), onClick)
    }

    class ViewHolder(view: View) : RecyclerView.ViewHolder(view) {
        private val nameView = view.findViewById<TextView>(android.R.id.text1)
        private val detailView = view.findViewById<TextView>(android.R.id.text2)

        fun bind(entry: DirEntry, onClick: (DirEntry) -> Unit) {
            nameView.text = if (entry.isDirectory) "📁 ${entry.name}" else "📄 ${entry.name}"
            val sizeStr = when {
                entry.isDirectory -> "文件夹"
                entry.size < 1024 -> "${entry.size} B"
                entry.size < 1024 * 1024 -> "${entry.size / 1024} KB"
                else -> "%.1f MB".format(entry.size / (1024.0 * 1024.0))
            }
            detailView.text = sizeStr
            itemView.setOnClickListener { onClick(entry) }
        }
    }

    class DiffCallback : DiffUtil.ItemCallback<DirEntry>() {
        override fun areItemsTheSame(oldItem: DirEntry, newItem: DirEntry) = oldItem.uri == newItem.uri
        override fun areContentsTheSame(oldItem: DirEntry, newItem: DirEntry) = oldItem == newItem
    }
}
