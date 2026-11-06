package com.mdreader.database

import androidx.room.Entity
import androidx.room.PrimaryKey

@Entity(tableName = "link_index_table")
data class LinkIndexEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val sourcePath: String,
    val targetPath: String,
    val linkText: String,
    val blockId: String? = null // 块级链接的 blockId
)
