package com.mdreader

import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import androidx.recyclerview.widget.DiffUtil
import androidx.recyclerview.widget.ListAdapter
import androidx.recyclerview.widget.RecyclerView

class TagFileAdapter(private val onClick: (String) -> Unit) :
    ListAdapter<com.mdreader.DirEntry, TagFileAdapter.ViewHolder>(DiffCallback()) {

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

        fun bind(entry: DirEntry, onClick: (String) -> Unit) {
            nameView.text = "📄 ${entry.name}"
            detailView.text = ""
            itemView.setOnClickListener { onClick(entry.uri.toString()) }
        }
    }

    class DiffCallback : DiffUtil.ItemCallback<DirEntry>() {
        override fun areItemsTheSame(oldItem: DirEntry, newItem: DirEntry) = oldItem.uri == newItem.uri
        override fun areContentsTheSame(oldItem: DirEntry, newItem: DirEntry) = oldItem == newItem
    }
}
