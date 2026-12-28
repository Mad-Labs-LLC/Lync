/*
	Lync Server
	https://github.com/Iron-Stag-Games/Lync
	Copyright (C) 2025  Iron Stag Games

	This library is free software; you can redistribute it and/or
	modify it under the terms of the GNU Lesser General Public
	License as published by the Free Software Foundation; either
	version 2.1 of the License, or (at your option) any later version.

	This library is distributed in the hope that it will be useful,
	but WITHOUT ANY WARRANTY; without even the implied warranty of
	MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the GNU
	Lesser General Public License for more details.

	You should have received a copy of the GNU Lesser General Public
	License along with this library; if not, write to the Free Software
	Foundation, Inc., 51 Franklin Street, Fifth Floor, Boston, MA  02110-1301
	USA
*/

/**
 * Editors cannot tell children with the same name apart, so there is one for all of them.
 * @param {Object} target An instance in the sourcemap
 * @param {string} name
 * @returns {Object} Its child with that name, which is made when there is none
 */
function childOf(target, name) {
	const known = target.children.find(child => child.name == name)
	if (known) return known
	const child = { 'name': name, 'className': 'Folder', 'filePaths': [], 'children': [] }
	target.children.push(child)
	return child
}

module.exports = { childOf }
